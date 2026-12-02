import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import {
  queueBackgroundTurn,
  runBackgroundTurn,
  type BackgroundTurnResult,
  type BackgroundTurnRow,
} from "@/lib/tensor-background-turn";
import type { TensorCloudConfig } from "@/lib/tensor-cloud";
import { serverHelperCall } from "@/lib/tensor-helper-call";
import {
  editQualityReply,
  QualityError,
  reactToQualityComment,
  readQualityConfig,
  readQualityThread,
  replyInQualityThread,
  setQualityThreadStatus,
} from "@/lib/tensor-quality";
import {
  CHATTER_MAX_CHARS,
  onlyThanks,
  REACTIONS,
  readTriage,
  threadLines,
  triageMessages,
  turnReactions,
  type ThreadLine,
  type Triage,
} from "@/lib/tensor-quality-reactions";

/**
 * Tensor as a teammate on the published app: a comment its owner leaves there with Quality is
 * picked up and fixed with nobody opening Tensor.
 *
 * Quality's webhook (app/api/tensor/quality/webhook) hands each new thread and reply here. Only
 * the project's own people are listened to (its owner, and those it is shared with): a visitor's
 * comment (Quality's "Anyone" mode) never runs the agent, or anyone could edit the site and spend
 * the owner's credits by typing. Of theirs, Tensor takes up (decided 2026-11-26, cloud/ROADMAP.md
 * in the Tensor repository):
 * - always: a comment that @-mentions Tensor (Quality says so in `mentions_partner`), and any
 *   reply in a thread Tensor is in, until someone else is named there (lastAddressed);
 * - with "fix my comments" on, also: a new thread the owner starts.
 * A teammate's new thread, or a thread Tensor is not in, needs "@Tensor". A short comment that
 * needs no work (a thanks, a joke, an "ok") gets a reaction that fits it, not a turn
 * (lib/tensor-quality-reactions.ts).
 *
 * A new thread that does not name Tensor waits until 30 seconds pass with no other comment, so a
 * burst of them is one turn, and one publish. A comment that @-mentions Tensor, or answers it in its
 * own thread, is taken up at once: someone is waiting on Tensor (Bola, 2026-12-01). When a comment
 * asks for work, Tensor first says a line of its own about that request (written by the helper
 * that sorts comments, never a stock "On it"), and edits it into what it did when the turn ends.
 * A greeting or a question gets only the answer. Tensor never resolves a thread: a thread is a
 * conversation, and the person closes it when they are done with it (Bola, 2026-12-01).
 *
 * Docs: https://docs.usequality.app/docs/connect/script/cencori (Step 9, webhooks; Step 11, threads).
 */

type Admin = ReturnType<typeof createAdminClient>;

const COMMENTS = "tensor_cloud_quality_comments";
const BACKGROUND = "tensor_cloud_background_turns";
/** How long Tensor waits after a comment for others that follow it. */
export const QUIET_MS = 30_000;
/** How old a signed event may be. */
const SIGNATURE_TOLERANCE_S = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------------------------
// The webhook

/**
 * Whether an event really came from Quality: `Quality-Signature: t=<unix seconds>,v1=<hex>`,
 * an HMAC-SHA256 of `${t}.${raw body}` with the webhook's secret, made in the last five minutes.
 */
export function verifyQualitySignature(secret: string, header: string | null, rawBody: string, now = Date.now()): boolean {
  if (!header) return false;
  const parts = new Map(
    header.split(",").map((part) => {
      const at = part.indexOf("=");
      return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
    }),
  );
  const t = parts.get("t");
  const v1 = parts.get("v1");
  if (!t || !v1 || !/^\d+$/.test(t) || !/^[0-9a-f]+$/i.test(v1)) return false;
  if (Math.abs(now / 1000 - Number(t)) > SIGNATURE_TOLERANCE_S) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export type QualityEvent = {
  id: string;
  type: string;
  created_at?: string;
  team_id?: string;
  project_id?: string;
  thread?: { id?: string; status?: string; page_url?: string; page_title?: string };
  comment?: {
    id?: string;
    content?: string;
    /** member (the team's owner and members), guest, visitor, agent, or partner (Tensor's own). */
    author?: { id?: string; name?: string; type?: string };
    /** Whether the comment @-mentions Tensor. */
    mentions_partner?: boolean;
  };
};

/** A comment as plain text: Quality sends HTML. */
export function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Whether someone is the project's owner or one of the people it is shared with. */
async function onProject(admin: Admin, ownerId: string, taskId: string, userId: string): Promise<boolean> {
  if (userId === ownerId) return true;
  const { data, error } = await admin.from("tensor_project_members").select("user_id").eq("task_id", taskId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/** Where a comment is, as Quality's thread calls take it. */
export type ThreadAt = { userId: string; taskId: string; threadId: string };

/**
 * `now`: someone is talking to Tensor (an @Tensor, or a reply in a thread Tensor is in), so it is
 * taken up at once; otherwise it waits out QUIET_MS for the comments that follow it.
 */
export type Received = { kept: false; why: string } | { kept: true; taskId: string; now: boolean };

/** Whether a comment @-mentions someone (Tensor's own mention is said apart, by Quality). */
function mentionsSomeone(text: string): boolean {
  return /(?:^|\s)@[\p{L}\p{N}_]/u.test(text.replace(/(?:^|\s)@tensor\b/gi, " "));
}

/** "@Tensor" typed out, not picked from Quality's menu, is still asking Tensor. */
const TYPED_MENTION = /(?:^|\s)@tensor\b/i;

/**
 * Who the last comment before this one that named anyone was talking to, in a thread as Quality
 * returns it: "tensor" when it named Tensor, "someone" when it named only other people, null when
 * no earlier comment named anyone (or the thread could not be read). Tensor's own replies name no
 * one. A conversation with Tensor goes on without "@Tensor" each time until someone else is
 * brought in (Bola, 2026-12-01).
 */
export function lastAddressed(thread: unknown, commentId: string | undefined): "tensor" | "someone" | null {
  const root = thread && typeof thread === "object" ? (thread as Record<string, unknown>) : {};
  const inner = root.thread && typeof root.thread === "object" ? (root.thread as Record<string, unknown>) : root;
  const comments = (Array.isArray(inner.comments) ? inner.comments : Array.isArray(root.comments) ? root.comments : []) as Array<
    Record<string, unknown>
  >;
  const at = commentId ? comments.findIndex((comment) => comment?.id === commentId) : -1;
  const before = at >= 0 ? comments.slice(0, at) : comments;
  for (const comment of [...before].reverse()) {
    const author = comment?.author && typeof comment.author === "object" ? (comment.author as Record<string, unknown>) : {};
    if (author.type === "partner" || typeof comment?.content !== "string") continue;
    const html = comment.content;
    // Quality's picked mentions: <span class="mention-tag" data-type="mention" data-label="Ada">.
    const labels = [...html.matchAll(/<span\b[^>]*data-type="mention"[^>]*>/gi)].map((tag) => tag[0].match(/data-label="([^"]*)"/i)?.[1] ?? "");
    const text = plainText(html);
    const tensor = labels.some((label) => /^tensor$/i.test(label.trim())) || TYPED_MENTION.test(text);
    if (tensor) return "tensor";
    if (labels.length > 0 || mentionsSomeone(text)) return "someone";
  }
  return null;
}

/** Whether Tensor is in a thread already: a comment there was kept for it before. */
async function tensorInThread(admin: Admin, taskId: string, threadId: string, eventId: string): Promise<boolean> {
  const { data, error } = await admin
    .from(COMMENTS)
    .select("event_id")
    .eq("task_id", taskId)
    .eq("thread_id", threadId)
    .neq("event_id", eventId)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * Keeps a new thread or reply for Tensor to act on, if it is for Tensor (see the top of this
 * file). Safe to receive the same event again.
 */
export async function receiveQualityEvent(
  admin: Admin,
  event: QualityEvent,
  /** The thread as Quality has it, to see who a reply without a mention is for; left out, it is Tensor's. */
  readThread?: (at: ThreadAt) => Promise<unknown>,
): Promise<Received> {
  if (event.type !== "thread.created" && event.type !== "comment.created" && event.type !== "comment.mentioned") {
    return { kept: false, why: "not a comment" };
  }
  // Tensor's own replies come back as events too; it never answers itself.
  const kind = event.comment?.author?.type;
  if (kind === "partner") return { kept: false, why: "Tensor's own" };
  if (kind !== undefined && kind !== "member") return { kept: false, why: "not the project's people" };
  const taskId = event.project_id;
  const threadId = event.thread?.id;
  const content = plainText(event.comment?.content ?? "");
  if (!taskId || !UUID.test(taskId) || !threadId || !content) return { kept: false, why: "incomplete" };

  const { data: link, error } = await admin
    .from("tensor_cloud_quality")
    .select("task_id, user_id, auto_fix")
    .eq("task_id", taskId)
    .maybeSingle();
  if (error) throw error;
  const quality = link as { task_id: string; user_id: string; auto_fix: boolean } | null;
  if (!quality || quality.user_id !== event.team_id) return { kept: false, why: "not a Tensor project with Quality on" };
  const mentioned = event.comment?.mentions_partner === true || TYPED_MENTION.test(content);
  // Edited to add "@Tensor": only that mention is news.
  if (event.type === "comment.mentioned" && !mentioned) return { kept: false, why: "not for Tensor" };
  // People are synced to Quality with their Tensor ids, but comments come back with Quality's own
  // id for the author (seen 2026-12-01), and nothing Quality returns maps one to the other. Until
  // Quality sends ours, a "member" is enough: Quality marks only the people Cencori synced into
  // the owner's team that way, so it is the owner or someone they share a project with, though
  // perhaps another of the owner's projects than this one. Guests and visitors never get here
  // (author.type, above).
  const author = event.comment?.author?.id;
  if (!author) return { kept: false, why: "not the project's people" };
  const byTensorId = await onProject(admin, quality.user_id, taskId, author);
  if (!byTensorId && kind !== "member") return { kept: false, why: "not the project's people" };

  let inThread = event.type === "thread.created" ? false : await tensorInThread(admin, taskId, threadId, event.id);
  // Tensor is in the thread, but the last comment that named anyone may have brought someone
  // else in: then a reply without "@Tensor" is for them. A thread that cannot be read is Tensor's.
  if (inThread && !mentioned && readThread) {
    const thread = await readThread({ taskId, threadId, userId: quality.user_id }).catch(() => null);
    if (lastAddressed(thread, event.comment?.id) === "someone") inThread = false;
  }
  if (!mentioned) {
    // Without our id the owner cannot be told from a teammate; either one's new thread counts.
    // A conversation Tensor is already in goes on whatever the setting. "Fix my comments" decides
    // only whether a new thread that does not name Tensor is taken up.
    const ownersThread = event.type === "thread.created" && (author === quality.user_id || !byTensorId);
    if (!inThread && !ownersThread) return { kept: false, why: "not for Tensor: no @Tensor" };
    if (!inThread && !quality.auto_fix) return { kept: false, why: "fixing comments is off" };
    if (mentionsSomeone(content)) return { kept: false, why: "meant for someone else" };
  }
  const { error: kept } = await admin.from(COMMENTS).upsert(
    {
      author_id: event.comment?.author?.id ?? null,
      author_name: event.comment?.author?.name?.slice(0, 200) ?? null,
      comment_id: event.comment?.id ?? null,
      content: content.slice(0, 4000),
      event_id: event.id,
      page_title: event.thread?.page_title?.slice(0, 300) ?? null,
      page_url: event.thread?.page_url?.slice(0, 2000) ?? null,
      task_id: taskId,
      thread_id: threadId,
      user_id: quality.user_id,
    },
    { ignoreDuplicates: true, onConflict: "event_id" },
  );
  if (kept) throw kept;
  return { kept: true, now: mentioned || inThread, taskId };
}

// ---------------------------------------------------------------------------------------------
// Acting on them

export type WaitingComment = {
  event_id: string;
  task_id: string;
  user_id: string;
  thread_id: string;
  content: string;
  page_url: string | null;
  page_title: string | null;
  received_at: string;
  /** Who left it: the team's owner or one of its members. */
  author_name?: string | null;
  /** Quality's id for the comment, to react to it. */
  comment_id?: string | null;
};

const WAITING_COLUMNS = "event_id, task_id, user_id, thread_id, content, page_url, page_title, received_at, author_name, comment_id";

/** What Tensor is asked to do: the owner's comments, as a request from them, and how to finish. */
export function commentsPrompt(
  comments: WaitingComment[],
  recentReactions: string[] = [],
  /** Each thread so far, before these comments, so Tensor answers as part of the conversation. */
  history: Map<string, ThreadLine[]> = new Map(),
): string {
  const site = comments.map((comment) => comment.page_url).find(Boolean);
  let origin: string | null = null;
  try {
    origin = site ? new URL(site).origin : null;
  } catch {
    origin = null;
  }
  const one = comments.length === 1;
  // Who left them: the project's owner or people on its team (lib/tensor-teams.ts).
  const authors = [...new Set(comments.map((comment) => comment.author_name?.trim()).filter((name): name is string => Boolean(name)))];
  const who =
    authors.length === 0
      ? "Someone on this project's team"
      : authors.length === 1
        ? `${authors[0]}, on this project's team,`
        : `${authors.slice(0, -1).join(", ")} and ${authors.at(-1)}, on this project's team,`;
  // Replies in one thread read together, in the order they were left.
  const threads = new Map<string, WaitingComment[]>();
  for (const comment of comments) threads.set(comment.thread_id, [...(threads.get(comment.thread_id) ?? []), comment]);
  const listed = [...threads.entries()].map(([thread, said]) => {
    const page = said[0].page_title || said[0].page_url || "the site";
    const where = said[0].page_url && said[0].page_title ? `${said[0].page_title} (${said[0].page_url})` : page;
    const before = history.get(thread) ?? [];
    const earlier = before.length > 0 ? `  Earlier in this thread:\n${before.map((line) => `    ${line.who}: ${line.said}`).join("\n")}\n  New:\n` : "";
    return `- On ${where}, thread ${thread}:\n${earlier}${said
      .map((comment) => `  ${comment.comment_id ? `[comment ${comment.comment_id}] ` : ""}"${comment.content.replace(/\n+/g, " ")}"`)
      .join("\n")}`;
  });

  return [
    `${who} just left ${one ? "a comment" : `${comments.length} comments`} on the published app${origin ? ` at ${origin}` : ""}, in the comment threads on the site. Treat ${one ? "it" : "them"} as ${authors.length > 1 ? "the team" : "them"} talking to you directly, as a teammate.`,
    "",
    ...listed,
    "",
    "Some comments are just conversation: a greeting, small talk, a question. Answer those the way a teammate would in a chat: short and natural, replying to what they actually said, in the light of the thread so far. Do not tell them the site is live, sum up the project, or offer to make changes unless they asked about that, and do not repeat what you already said in the thread.",
    "",
    "When a comment asks for a change, first run `node /data/home/tools/tensor.mjs feedback THREAD_ID` to see exactly which element they pinned it to and what the page was doing, then make the change.",
    "- Commit each change on its own as soon as it works, with a plain message that says what changed and that it was asked for on the site, such as \"Centre the footer copyright line (asked for on the site)\". These commits are how the change is found and undone later.",
    "- When everything is done and works, publish with `node /data/home/tools/tensor.mjs publish`. They asked for these changes on the live site, so publishing them is what they want.",
    "- If a comment is unclear, or needs something only they can give (a key, a choice between options), do not guess: leave it and say why.",
    "- A comment that asks a question and asks for no change: answer it and change nothing. A question about what changed is answered from `git log` and what you remember of the project.",
    "",
    "Your answer goes into each thread as your reply there, where the team reads it. Finish with exactly one line per thread, and nothing after them:",
    "THREAD <thread id> | <done, answered or needs-you> | <your reply in that thread>",
    "- done: the change is made and published.",
    "- answered: you answered a question and changed nothing.",
    "- needs-you: you could not do it, or need something from them; the reply says what, or asks the question.",
    "The reply is one or two plain sentences, as you would tell a teammate; Markdown is fine. Do not quote the comment back. Say what you did only when you did something.",
    "",
    "You may also react to a comment, as a teammate would in a chat (a 🎉 for good news, a 😂 for a joke), with a line after the THREAD lines:",
    "REACT <comment id> | <emoji>",
    `Only when it fits, at most one per comment, from: ${REACTIONS.join(" ")}.${
      recentReactions.length > 0 ? ` You reacted with ${[...new Set(recentReactions)].slice(0, 8).join(" ")} lately here: vary.` : ""
    }`,
  ].join("\n");
}

/** Each thread as Quality has it, without the comments about to be answered: what came before them. */
async function threadsSoFar(voice: ThreadVoice, comments: WaitingComment[]): Promise<Map<string, ThreadLine[]>> {
  const history = new Map<string, ThreadLine[]>();
  const threads = new Map<string, WaitingComment[]>();
  for (const comment of comments) threads.set(comment.thread_id, [...(threads.get(comment.thread_id) ?? []), comment]);
  await Promise.all(
    [...threads].map(async ([threadId, said]) => {
      const at = { taskId: said[0].task_id, threadId, userId: said[0].user_id };
      const lines = threadLines(await voice.read(at).catch(() => null), plainText, 12);
      const fresh = new Set(said.map((comment) => comment.content.replace(/\s+/g, " ").slice(0, 400)));
      // The thread as Quality has it ends with the new comments; what is before them is history.
      while (lines.length > 0 && fresh.has(lines.at(-1)?.said ?? "")) lines.pop();
      if (lines.length > 0) history.set(threadId, lines);
    }),
  );
  return history;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitingComments(admin: Admin, taskId: string): Promise<WaitingComment[]> {
  const { data, error } = await admin
    .from(COMMENTS)
    .select(WAITING_COLUMNS)
    .eq("task_id", taskId)
    .is("background_turn_id", null)
    .is("reaction", null)
    .order("received_at", { ascending: true })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as WaitingComment[];
}

// ---------------------------------------------------------------------------------------------
// Tensor in the thread

/** How a turn went in a thread: changed and published (done), answered, or open for them (needs-you). */
export type ThreadOutcome = { state: "done" | "answered" | "needs-you"; reply: string };

/** What Tensor's last message says for each thread: its `THREAD id | state | reply` lines. */
export function threadOutcomes(words: string | null): Map<string, ThreadOutcome> {
  const outcomes = new Map<string, ThreadOutcome>();
  for (const line of (words ?? "").split("\n")) {
    const match = line.trim().match(/^THREAD\s+(\S+)\s*\|\s*(done|answered|needs-you)\s*\|\s*(.+)$/i);
    if (match) outcomes.set(match[1], { reply: match[3].trim(), state: match[2].toLowerCase() as ThreadOutcome["state"] });
  }
  return outcomes;
}

/** Tensor's last message without its thread lines: the note a chat is shown later. */
export function withoutThreadLines(words: string): string {
  const outcomes = [...threadOutcomes(words).values()];
  const note = words
    .split("\n")
    .filter((line) => !/^(?:THREAD|REACT)\s+\S+\s*\|/i.test(line.trim()))
    .join("\n")
    .trim();
  return note || outcomes.map((outcome) => outcome.reply).join("\n");
}

/**
 * The id of Tensor's reply in one thread for one turn. Quality takes ids Tensor chooses, and the
 * same id again is the same reply, so it is made from the turn and the thread: Tensor's first line
 * is posted once whatever is retried, and edited later by the same id.
 */
export function replyId(turnId: string, threadId: string): string {
  const hex = createHash("sha256").update(`tensor-quality-reply:${turnId}:${threadId}`).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** What Tensor says in the threads; each call may fail without stopping the work. */
export type ThreadVoice = {
  reply: (at: ThreadAt, id: string, content: string) => Promise<unknown>;
  edit: (at: ThreadAt, id: string, content: string) => Promise<unknown>;
  status: (at: ThreadAt, status: "resolved" | "open") => Promise<unknown>;
  react: (at: ThreadAt, commentId: string, emoji: string) => Promise<unknown>;
  /** The thread as Quality has it, for what was said before a comment. */
  read: (at: ThreadAt) => Promise<unknown>;
};

/** Tensor's voice in Quality, or null when Quality is not set up here. */
export function qualityVoice(): ThreadVoice | null {
  const config = readQualityConfig();
  if (!config) return null;
  return {
    edit: (at, id, content) => editQualityReply(config, at, { content, id }),
    react: (at, commentId, emoji) => reactToQualityComment(config, at, commentId, emoji),
    read: (at) => readQualityThread(config, at),
    reply: (at, id, content) => replyInQualityThread(config, at, { content, id }),
    status: (at, status) => setQualityThreadStatus(config, at, status),
  };
}

const quietly = (what: string) => (failure: unknown) => console.error(`[Tensor Quality] ${what} failed`, failure);

/**
 * In each thread where work was asked for, the line Tensor wrote for it (the newest comment's),
 * so they know it has the request before the turn ends. Nothing is said in a thread that only
 * talked: the answer is the reply. The line is later edited into what Tensor did.
 */
async function sayAck(voice: ThreadVoice, turnId: string, comments: WaitingComment[], acks: Map<string, string>): Promise<Set<string>> {
  const byThread = new Map<string, string>();
  for (const comment of comments) {
    const ack = acks.get(comment.event_id);
    if (ack) byThread.set(comment.thread_id, ack);
  }
  const said = new Set<string>();
  await Promise.all(
    [...byThread].map(([threadId, ack]) =>
      voice
        .reply({ taskId: comments[0].task_id, threadId, userId: comments[0].user_id }, replyId(turnId, threadId), ack)
        .then(() => void said.add(threadId))
        .catch(quietly("Acknowledging")),
    ),
  );
  return said;
}

/** What a thread is told when the turn gave no line for it. */
function fallbackReply(result: BackgroundTurnResult, threads: number): ThreadOutcome {
  if (result.status === "busy") {
    return { reply: "I couldn't get to this in time. Leave another comment and I'll pick it up.", state: "needs-you" };
  }
  if (result.status !== "completed") {
    return { reply: "I couldn't finish this one. Open the project in Tensor to see where it got to.", state: "needs-you" };
  }
  const note = result.reply ? withoutThreadLines(result.reply) : "";
  // One thread: Tensor's note is about it. Several: the note may be about another one.
  if (threads === 1 && note) return { reply: note, state: "answered" };
  return { reply: "Done. Open the project in Tensor for the details.", state: "answered" };
}

/** Turns Tensor's first line in each thread into what it did; a thread it could not finish is left open for them. */
export async function sayHowItWent(
  voice: ThreadVoice,
  turnId: string,
  comments: WaitingComment[],
  result: BackgroundTurnResult,
  /** The threads Tensor said a first line in; unknown (a turn taken over after a restart) means try each. */
  said?: Set<string>,
): Promise<void> {
  const threads = [...new Set(comments.map((comment) => comment.thread_id))];
  const outcomes = result.status === "busy" ? new Map<string, ThreadOutcome>() : threadOutcomes(result.reply);
  await Promise.all(
    threads.map(async (threadId) => {
      const at = { taskId: comments[0].task_id, threadId, userId: comments[0].user_id };
      const fallback = fallbackReply(result, threads.length);
      let outcome = outcomes.get(threadId) ?? fallback;
      // Only a turn that ended well resolves anything.
      if (outcome.state === "done" && result.status !== "completed") outcome = fallback;
      const id = replyId(turnId, threadId);
      // Nothing was said first (a greeting, a question): the answer is the reply.
      const answered = said && !said.has(threadId) ? voice.reply(at, id, outcome.reply) : voice.edit(at, id, outcome.reply);
      await answered.catch(async (failure: unknown) => {
        // The first line never made it (Quality was down then, or a turn taken over after a restart
        // that said none): the reply is posted now.
        if (failure instanceof QualityError && failure.status === 404) return voice.reply(at, id, outcome.reply);
        throw failure;
      }).catch(quietly("Answering in a thread"));
      // Finished work leaves the thread as it is: they may keep talking, and they resolve it.
      // A reply in a thread resolved earlier that Tensor could not finish: it is open for them.
      if (outcome.state === "needs-you") await voice.status(at, "open").catch(quietly("Reopening a thread"));
    }),
  );
  // Reactions the turn chose, to the comments it was given and no others.
  if (result.status === "busy") return;
  const given = new Map(comments.filter((comment) => comment.comment_id).map((comment) => [comment.comment_id as string, comment]));
  await Promise.all(
    turnReactions(result.reply).map(({ commentId, emoji }) => {
      const comment = given.get(commentId);
      if (!comment) return undefined;
      return voice
        .react({ taskId: comment.task_id, threadId: comment.thread_id, userId: comment.user_id }, commentId, emoji)
        .catch(quietly("Reacting"));
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Comments that need a reaction, not a turn

/** What Tensor reacted with lately in a project, newest first, so it can vary. */
async function recentReactions(admin: Admin, taskId: string): Promise<string[]> {
  const { data, error } = await admin
    .from(COMMENTS)
    .select("reaction")
    .eq("task_id", taskId)
    .not("reaction", "is", null)
    .neq("reaction", "")
    .order("received_at", { ascending: false })
    .limit(8);
  if (error) return [];
  return ((data ?? []) as Array<{ reaction: string | null }>).map((row) => row.reaction).filter((emoji): emoji is string => Boolean(emoji));
}

/**
 * Asks the helper model whether a short comment needs work or only a reaction, with the thread so
 * far. Without an answer (no key, the day's helper calls used), a plain thanks gets a 👍 and
 * everything else is work.
 */
async function triageComment(voice: ThreadVoice, comment: WaitingComment, recent: string[]): Promise<Triage> {
  const at = { taskId: comment.task_id, threadId: comment.thread_id, userId: comment.user_id };
  const thread = threadLines(await voice.read(at).catch(() => null), plainText);
  // The thread as Quality has it may already end with this comment.
  if (thread.at(-1)?.said === comment.content.replace(/\s+/g, " ").slice(0, 400)) thread.pop();
  const answer = await serverHelperCall(
    comment.user_id,
    triageMessages({ author: comment.author_name ?? null, comment: comment.content, recent, thread }),
    { route: "quality-reaction", taskId: comment.task_id },
  );
  if (answer === null) return onlyThanks(comment.content) ? { emoji: "👍", kind: "react" } : { ack: null, kind: "work" };
  return readTriage(answer);
}

/**
 * Reads what is waiting. A short comment that needs no work gets its reaction (or nothing) and is
 * marked handled. What is left needs a turn; for each comment that asks for work, the line Tensor
 * says first, by event id. A greeting or a question gets no such line: its answer is the reply.
 */
async function sortComments(
  admin: Admin,
  voice: ThreadVoice,
  waiting: WaitingComment[],
  triage: (comment: WaitingComment, recent: string[]) => Promise<Triage>,
): Promise<{ left: WaitingComment[]; acks: Map<string, string> }> {
  const acks = new Map<string, string>();
  const recent = await recentReactions(admin, waiting[0].task_id);
  const handled = new Set<string>();
  for (const comment of waiting) {
    const decided = await triage(comment, recent).catch((): Triage => ({ ack: null, kind: "work" }));
    if (decided.kind === "work") {
      if (decided.ack) acks.set(comment.event_id, decided.ack);
      continue;
    }
    // Only a short comment with an id to react to is ever left at a reaction; anything else that
    // the helper thought was chatter is answered in words instead.
    if (decided.kind === "talk" || !comment.comment_id || comment.content.length > CHATTER_MAX_CHARS) continue;
    const reaction = decided.kind === "react" ? decided.emoji : "";
    // Marked first, only while it still waits, so two calls never both react.
    const { data: marked, error } = await admin
      .from(COMMENTS)
      .update({ reaction })
      .eq("event_id", comment.event_id)
      .is("background_turn_id", null)
      .is("reaction", null)
      .select("event_id");
    if (error) throw error;
    if (!marked || marked.length === 0) continue;
    handled.add(comment.event_id);
    if (decided.kind === "react") {
      recent.unshift(decided.emoji);
      await voice
        .react({ taskId: comment.task_id, threadId: comment.thread_id, userId: comment.user_id }, comment.comment_id as string, decided.emoji)
        .catch(quietly("Reacting"));
    }
  }
  return { acks, left: waiting.filter((comment) => !handled.has(comment.event_id)) };
}

/**
 * Called after each kept comment: waits for the owner to stop commenting, then hands everything
 * waiting in the project to one background turn. When a later comment arrives in the meantime,
 * this one leaves it to that comment's own call, which waits again.
 */
export async function takeUpComments(
  admin: Admin,
  cloud: TensorCloudConfig,
  taskId: string,
  options: {
    quietMs?: number;
    run?: (row: BackgroundTurnRow) => Promise<BackgroundTurnResult | void>;
    wait?: boolean;
    voice?: ThreadVoice | null;
    triage?: (comment: WaitingComment, recent: string[]) => Promise<Triage>;
  } = {},
): Promise<BackgroundTurnRow | null> {
  const quietMs = options.quietMs ?? QUIET_MS;
  if (quietMs > 0 && options.wait !== false) await sleep(quietMs);

  const everything = await waitingComments(admin, taskId);
  if (everything.length === 0) return null;
  const newest = Date.parse(everything.at(-1)?.received_at ?? "");
  if (Number.isFinite(newest) && Date.now() - newest < quietMs - 1_000) return null;

  const voice = options.voice === undefined ? qualityVoice() : options.voice;
  // A thanks or a joke gets a reaction; only what is left needs a turn.
  const sorted = voice
    ? await sortComments(admin, voice, everything, options.triage ?? ((comment, recent) => triageComment(voice, comment, recent)))
    : { acks: new Map<string, string>(), left: everything };
  const waiting = sorted.left;
  if (waiting.length === 0) return null;
  const recent = voice ? await recentReactions(admin, taskId) : [];
  const history = voice ? await threadsSoFar(voice, waiting) : new Map<string, ThreadLine[]>();

  // The turn is put on record first, then the comments claimed for it; another call that got
  // here at the same moment claims none, and its turn is taken back.
  const row = await queueBackgroundTurn(admin, {
    prompt: commentsPrompt(waiting, recent, history),
    source: "quality",
    taskId,
    userId: waiting[0].user_id,
  });
  const { data: claimed, error } = await admin
    .from(COMMENTS)
    .update({ background_turn_id: row.id })
    .in("event_id", waiting.map((comment) => comment.event_id))
    .is("background_turn_id", null)
    .select(WAITING_COLUMNS);
  if (error) throw error;
  const mine = ((claimed ?? []) as WaitingComment[]).sort((a, b) => a.received_at.localeCompare(b.received_at));
  if (mine.length === 0) {
    await admin.from(BACKGROUND).delete().eq("id", row.id);
    return null;
  }
  if (mine.length !== waiting.length) {
    row.prompt = commentsPrompt(mine, recent, history);
    await admin.from(BACKGROUND).update({ prompt: row.prompt }).eq("id", row.id);
  }

  const said = voice ? await sayAck(voice, row.id, mine, sorted.acks) : new Set<string>();
  const result = await (options.run ?? ((queued) => runBackgroundTurn(admin, cloud, queued)))(row);
  if (voice && result) await sayHowItWent(voice, row.id, mine, result, said);
  return row;
}

/**
 * Runs a turn the sweep took over from a server that went away, and for a turn on comments,
 * answers in their threads as takeUpComments would have.
 */
export async function runAdoptedTurn(
  admin: Admin,
  cloud: TensorCloudConfig,
  row: BackgroundTurnRow,
  options: { run?: (row: BackgroundTurnRow) => Promise<BackgroundTurnResult>; voice?: ThreadVoice | null } = {},
): Promise<BackgroundTurnResult> {
  const result = await (options.run ?? ((queued) => runBackgroundTurn(admin, cloud, queued)))(row);
  if (row.source !== "quality") return result;
  const voice = options.voice === undefined ? qualityVoice() : options.voice;
  if (!voice) return result;
  const { data, error } = await admin
    .from(COMMENTS)
    .select(WAITING_COLUMNS)
    .eq("background_turn_id", row.id);
  if (error) throw error;
  const comments = (data ?? []) as WaitingComment[];
  if (comments.length > 0) await sayHowItWent(voice, row.id, comments, result);
  return result;
}

/**
 * Comments left waiting longer than they should have been: the server restarted while it
 * waited for the owner to stop commenting. Taken up now, a project at a time.
 */
export async function sweepQualityInbox(admin: Admin, cloud: TensorCloudConfig): Promise<number> {
  const before = new Date(Date.now() - QUIET_MS * 3).toISOString();
  const { data, error } = await admin
    .from(COMMENTS)
    .select("task_id")
    .is("background_turn_id", null)
    .lt("received_at", before)
    .limit(100);
  if (error) throw error;
  const tasks = [...new Set(((data ?? []) as Array<{ task_id: string }>).map((row) => row.task_id))];
  for (const taskId of tasks) {
    void takeUpComments(admin, cloud, taskId, { quietMs: 0 }).catch((failure) =>
      console.error("[Tensor Quality] Taking up waiting comments failed", failure),
    );
  }
  return tasks.length;
}

// ---------------------------------------------------------------------------------------------
// The setting

export async function setQualityAutoFix(admin: Admin, taskId: string, on: boolean): Promise<void> {
  const { error } = await admin.from("tensor_cloud_quality").update({ auto_fix: on }).eq("task_id", taskId);
  if (error) throw error;
}

export async function readQualityAutoFix(admin: Admin, taskId: string): Promise<boolean> {
  const { data, error } = await admin.from("tensor_cloud_quality").select("auto_fix").eq("task_id", taskId).maybeSingle();
  if (error) throw error;
  return (data as { auto_fix?: boolean } | null)?.auto_fix ?? true;
}
