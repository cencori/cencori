import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import {
  queueBackgroundTurn,
  runBackgroundTurn,
  type BackgroundTurnDeps,
  type BackgroundTurnResult,
  type BackgroundTurnRow,
} from "@/lib/tensor-background-turn";
import type { TensorCloudConfig } from "@/lib/tensor-cloud";
import { memoryForElsewhere, rememberElsewhere } from "@/lib/tensor-memory";
import { serverHelperCall } from "@/lib/tensor-helper-call";
import {
  editQualityReply,
  qualityName,
  reactToQualityComment,
  readQualityConfig,
  readQualityThread,
  replyInQualityThread,
  setQualityThreadStatus,
} from "@/lib/tensor-quality";
import {
  ackMergeMessages,
  asReaction,
  CHATTER_MAX_CHARS,
  onlyThanks,
  REACTIONS,
  readMergedAck,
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
 * own thread, is taken up at once: someone is waiting on Tensor (Bola, 2026-12-01).
 *
 * It is a live conversation, however many messages come and whenever (Bola, 2026-12-01):
 * - One turn at a time in a project. What comes in while a turn waits to start is in its prompt,
 *   made when it starts; what comes in while it runs is given to it there and then (turn/steer),
 *   and Tensor reads it at its next step. What comes too late for it starts the next turn at once.
 * - Each comment is sorted as it comes: a thanks gets a reaction; a request gets a line of
 *   Tensor's own right away (the helper writes it, never a stock "On it"; several requests in a
 *   thread at once get one line for them all); a greeting or a question waits for Tensor's answer.
 * - Tensor talks in the threads while it works (`quality.mjs say`, written to its machine for each
 *   turn): it answers a quick question before the work, says when each thing is done, asks when it
 *   is stuck. It ends with a line per thread, which is posted as its own reply unless it already
 *   said everything there.
 * Tensor never resolves a thread: a thread is a conversation, and the person closes it when they
 * are done with it.
 *
 * Tensor's memory is the same here as in its chats (lib/tensor-memory.ts, "conversations
 * elsewhere"): each turn starts with what it remembers about the owner and the project, and what
 * was said in each thread is kept as a conversation of its own, which a chat can find and read.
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
  if (kind !== undefined && kind !== "member") {
    // Someone using their site (a visitor or guest) left a comment: never runs the agent, but the
    // owner hears about it in their one chat (lib/tensor-check-ins.ts), told together while waiting.
    if (kind === "visitor" || kind === "guest") await tellOwnerOfVisitor(admin, event).catch((error) => console.error("[Tensor Quality] Telling the owner failed", error));
    return { kept: false, why: "not the project's people" };
  }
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

/** A visitor's comment on a published site, for its owner to hear about from Tensor. */
async function tellOwnerOfVisitor(admin: Admin, event: QualityEvent): Promise<void> {
  if (event.type !== "thread.created" && event.type !== "comment.created") return;
  const taskId = event.project_id;
  const content = plainText(event.comment?.content ?? "");
  if (!taskId || !UUID.test(taskId) || !content) return;
  const { data } = await admin.from("tensor_cloud_quality").select("user_id").eq("task_id", taskId).maybeSingle();
  const owner = (data as { user_id: string } | null)?.user_id;
  if (!owner || owner !== event.team_id) return;
  const { data: task } = await admin.from("tensor_cloud_tasks").select("project_name").eq("id", taskId).maybeSingle();
  const site = (task as { project_name: string | null } | null)?.project_name ?? "their site";
  const where = event.thread?.page_title || event.thread?.page_url || "a page";
  const { queueEvent } = await import("@/lib/tensor-check-ins");
  await queueEvent(admin, {
    userId: owner,
    key: `quality:${taskId}`,
    about: `Someone using ${site} (a ${event.comment?.author?.type ?? "visitor"}${event.comment?.author?.name ? `, ${event.comment.author.name.slice(0, 80)}` : ""}) left a comment on ${where.slice(0, 200)}: "${content.slice(0, 600)}". You can fix it in the project, or answer them in the comment thread, if they want.`,
  });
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
  /** What Tensor remembers (memoryForElsewhere), and the owner's name as the threads show it. */
  about: { memory?: string; owner?: string | null } = {},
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
    const earlier = before.length > 0 ? `  The thread so far:\n${before.map((line) => `    ${line.who}: ${line.said}`).join("\n")}\n  New, for you:\n` : "";
    return `- On ${where}, thread ${thread}:\n${earlier}${said
      .map((comment) => `  ${comment.comment_id ? `[comment ${comment.comment_id}] ` : ""}"${comment.content.replace(/\n+/g, " ")}"`)
      .join("\n")}`;
  });

  return [
    `${who} just left ${one ? "a comment" : `${comments.length} comments`} on the published app${origin ? ` at ${origin}` : ""}, in the comment threads on the site. Treat ${one ? "it" : "them"} as ${authors.length > 1 ? "the team" : "them"} talking to you directly, as a teammate. It is a live conversation: they are on the site reading your replies as you post them, and may keep writing while you work.`,
    "",
    ...listed,
    "",
    ...(about.memory
      ? [
          about.memory,
          "",
          `Those notes are about ${about.owner ? `${about.owner}, the project's owner` : "the project's owner"}, and this project. When the owner comments, talk to them the way the notes say they like, by the name they go by, not only the account name the threads show. A comment from anyone else on the team is from someone else.`,
          "",
        ]
      : []),
    "What is said in these threads is remembered like your chats: they may bring it up with you in a chat later, as you can look up what was said in a chat (search_chats).",
    "",
    "Talk in the threads as you go, the way a teammate does in a chat:",
    `- \`${QUALITY_TOOL_COMMAND} say THREAD_ID "message"\` posts a message in a thread at once. Answer a quick question straight away rather than after the work; when there are several things to do, say when each is done as you finish it; ask as soon as you are stuck. Do not narrate every step: post when it is worth their attention.`,
    "- A request may already have a short line from you in the thread, posted the moment it came in. Do not acknowledge it again; get on with it.",
    "- More messages can reach you while you work, in a message that starts \"New in the threads\". Read them at once and fold them in: answer what is quick with say, take up new requests with the rest, and when a later message changes or cancels an earlier one, follow the later one.",
    "",
    "Nobody here sees Tensor's cards: ask what you need in the thread, in words, not with ask_questions. When they ask for deep research, call deep_research with the THREAD_ID it is for as its thread; its bottom line is posted there when it is done.",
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
    "THREAD <thread id> | <done, answered or needs-you> | <your reply in that thread, or - only when you already told them there how it went (the line Tensor posted when it took the request on does not count)>",
    "- done: the change is made and published.",
    "- answered: you answered a question and changed nothing.",
    "- needs-you: you could not do it, or need something from them; the reply says what, or asks the question.",
    "The reply is one or two plain sentences, as you would tell a teammate; Markdown is fine. Do not quote the comment back, and do not repeat what you already said there. Say what you did only when you did something.",
    "",
    "You may also react to a comment, as a teammate would in a chat (a 🎉 for good news, a 😂 for a joke), with a line after the THREAD lines:",
    "REACT <comment id> | <emoji>",
    `Only when it fits, at most one per comment, from: ${REACTIONS.join(" ")}.${
      recentReactions.length > 0 ? ` You reacted with ${[...new Set(recentReactions)].slice(0, 8).join(" ")} lately here: vary.` : ""
    }`,
  ].join("\n");
}

/** Each thread as Quality has it now, its last lines: the comments to answer are in it, and what Tensor already said. */
async function threadsSoFar(voice: ThreadVoice, comments: WaitingComment[]): Promise<Map<string, ThreadLine[]>> {
  const history = new Map<string, ThreadLine[]>();
  const threads = new Map<string, WaitingComment[]>();
  for (const comment of comments) threads.set(comment.thread_id, [...(threads.get(comment.thread_id) ?? []), comment]);
  await Promise.all(
    [...threads].map(async ([threadId, said]) => {
      const at = { taskId: said[0].task_id, threadId, userId: said[0].user_id };
      const lines = threadLines(await voice.read(at).catch(() => null), plainText, 14);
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
  return note || outcomes.map((outcome) => outcome.reply).filter((reply) => reply !== "-").join("\n");
}

/**
 * The id of one of Tensor's replies in one thread for one turn: its first line, or its answer when
 * the turn ends. Quality takes ids Tensor chooses, and the same id again is the same reply, so it
 * is made from the turn, the thread and which reply it is: each is posted once whatever is retried.
 */
export function replyId(turnId: string, threadId: string, which = "first"): string {
  const key = `tensor-quality-reply:${turnId}:${threadId}${which === "first" ? "" : `:${which}`}`;
  const hex = createHash("sha256").update(key).digest("hex");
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
 * In each thread where work was asked for, a line of Tensor's own about it, so they know it has the
 * request at once. Several requests in a thread at once get one line for them all. Nothing is said
 * in a thread that only talked: the answer is the reply. The line stays; what Tensor did follows.
 */
async function sayAck(voice: ThreadVoice, turnId: string, comments: WaitingComment[], acks: Map<string, string>): Promise<void> {
  const byThread = new Map<string, { lines: string[]; first: string }>();
  for (const comment of comments) {
    const ack = acks.get(comment.event_id);
    if (!ack) continue;
    const thread = byThread.get(comment.thread_id) ?? { first: comment.event_id, lines: [] };
    thread.lines.push(ack);
    byThread.set(comment.thread_id, thread);
  }
  await Promise.all(
    [...byThread].map(async ([threadId, { lines, first }]) => {
      const ack =
        lines.length === 1
          ? lines[0]
          : readMergedAck(
              await serverHelperCall(comments[0].user_id, ackMergeMessages(lines), { route: "quality-reaction", taskId: comments[0].task_id }).catch(() => null),
              lines,
            );
      // One line per burst: its id is the turn's, the thread's and the burst's first comment's.
      const id = replyId(turnId, threadId, `ack:${first}`);
      await voice.reply({ taskId: comments[0].task_id, threadId, userId: comments[0].user_id }, id, ack).catch(quietly("Acknowledging"));
    }),
  );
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

/** A thread's closing line when the turn left only "-" for it but never said anything there. */
function closingLine(outcome: ThreadOutcome, fallback: ThreadOutcome): string {
  if (outcome.state === "needs-you") return "I need you for this one. Open the project in Tensor to see where it got to.";
  // Its closing note when there is one, or a plain "Done".
  return fallback.reply;
}

/** What Tensor has said in a thread since the first of these comments, as Quality has the thread. */
async function tensorSaidAfter(voice: ThreadVoice, at: ThreadAt, comments: WaitingComment[], turnId: string): Promise<string[]> {
  if (comments.length === 0) return [];
  // Its acknowledgement ("Finding which element you mean…") is not an answer: Tensor still has to
  // say how it went. Acks carry ids Tensor chose, from the turn, the thread and a comment.
  const acks = new Set(comments.map((comment) => replyId(turnId, at.threadId, `ack:${comment.event_id}`)));
  const thread = await Promise.resolve()
    .then(() => voice.read(at))
    .catch(() => null);
  const lines = threadLines(thread, plainText, 60);
  const first = comments[0].content.replace(/\s+/g, " ").slice(0, 400);
  const from = lines.findIndex((line) => line.said === first && line.who !== "Tensor (you)");
  if (from < 0) return [];
  return lines
    .slice(from + 1)
    .filter((line) => line.who === "Tensor (you)" && !(line.id && acks.has(line.id)))
    .map((line) => line.said);
}

/** Says in each thread what Tensor did, after its first line; a thread it could not finish is left open for them. */
export async function sayHowItWent(
  voice: ThreadVoice,
  turnId: string,
  comments: WaitingComment[],
  result: BackgroundTurnResult,
  /** When the turn began: what Tensor said in a thread itself since then counts as its answer there. */
  since = Date.now(),
): Promise<void> {
  const threads = [...new Set(comments.map((comment) => comment.thread_id))];
  const outcomes = result.status === "busy" ? new Map<string, ThreadOutcome>() : threadOutcomes(result.reply);
  await Promise.all(
    threads.map(async (threadId) => {
      const at = { taskId: comments[0].task_id, threadId, userId: comments[0].user_id };
      const fallback = fallbackReply(result, threads.length);
      const line = outcomes.get(threadId);
      let outcome = line ?? fallback;
      // Only a turn that ended well can say it did the work.
      if (outcome.state === "done" && result.status !== "completed") outcome = fallback;
      // Nothing more to say: Tensor said it all in the thread as it went ("-", or no line at all).
      // What it said is read back from the thread itself, as well as from this server's own note
      // of it: the route Tensor posts through may be served by another of Cencori's servers.
      const already =
        result.status === "completed"
          ? [...saidSince(at, since).map((one) => one.text), ...(await tensorSaidAfter(voice, at, comments.filter((c) => c.thread_id === threadId), turnId))]
          : [];
      const saidItAll =
        result.status === "completed" &&
        (outcome !== fallback ? already.length > 0 && repeatsWhatWasSaid(outcome.reply, already) : already.length > 0 || spokeSince(at, since));
      // Its own reply, after the first line (if one was said), never in place of it.
      // "-" means it said it all as it went; when it did not (its say failed, or it only acknowledged),
      // the thread still hears how it went.
      const reply = outcome.reply.trim() === "-" ? closingLine(outcome, fallback) : outcome.reply;
      if (!saidItAll) await voice.reply(at, replyId(turnId, threadId, "answer"), reply).catch(quietly("Answering in a thread"));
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
  // Asked about all at once: ten comments in a row are sorted in the time of one.
  const decisions = await Promise.all(waiting.map((comment) => triage(comment, recent).catch((): Triage => ({ ack: null, kind: "work" }))));
  for (const [at, comment] of waiting.entries()) {
    const decided = decisions[at];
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

// ---------------------------------------------------------------------------------------------
// One conversation at a time

/** How recently a queued or running turn's server must have said it still has it. */
const ACTIVE_WITHIN_MS = 5 * 60_000;

/** What wakes a project's running turn, in this server, to read what just came in. */
const nudgers = new Map<string, Set<() => void>>();

/** Wakes the turn running on a project's comments, if this server is following it. */
export function nudgeQualityTurn(taskId: string): void {
  for (const wake of nudgers.get(taskId) ?? []) wake();
}

function onNudge(taskId: string, wake: () => void): () => void {
  const listening = nudgers.get(taskId) ?? new Set<() => void>();
  listening.add(wake);
  nudgers.set(taskId, listening);
  return () => {
    listening.delete(wake);
    if (listening.size === 0) nudgers.delete(taskId);
  };
}

/** What Tensor said in a thread itself (`quality.mjs say`), and when, by project and thread. */
const spoken = new Map<string, Array<{ at: number; text: string }>>();
const saidSince = (at: ThreadAt, since: number) => (spoken.get(`${at.taskId}:${at.threadId}`) ?? []).filter((one) => one.at >= since);
const spokeSince = (at: ThreadAt, since: number) => saidSince(at, since).length > 0;

/** Words alone, for telling whether two messages say the same thing. */
const gist = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Whether a closing reply only repeats what Tensor already said in the thread during the turn: it
 * was told to write "-" then, and once wrote the same words again (seen 2026-12-02).
 */
export function repeatsWhatWasSaid(reply: string, said: string[]): boolean {
  const words = gist(reply);
  if (!words) return true;
  return said.some((one) => {
    const before = gist(one);
    return before === words || (words.length >= 12 && before.includes(words));
  });
}

/** The turn on a project's comments that is queued or running, with a server still following it. */
async function activeQualityTurn(admin: Admin, taskId: string): Promise<{ id: string; status: string } | null> {
  const { data, error } = await admin
    .from(BACKGROUND)
    .select("id, status, heartbeat_at, created_at")
    .eq("task_id", taskId)
    .eq("source", "quality")
    .in("status", ["queued", "running"])
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw error;
  const fresh = Date.now() - ACTIVE_WITHIN_MS;
  const rows = (data ?? []) as Array<{ id: string; status: string; heartbeat_at?: string | null; created_at: string }>;
  return rows.find((row) => Date.parse(row.heartbeat_at ?? row.created_at) >= fresh) ?? null;
}

/** Gives comments to a turn, those still waiting only; returns what it got, oldest first. */
async function claim(admin: Admin, turnId: string, comments: WaitingComment[]): Promise<WaitingComment[]> {
  if (comments.length === 0) return [];
  const { data, error } = await admin
    .from(COMMENTS)
    .update({ background_turn_id: turnId })
    .in("event_id", comments.map((comment) => comment.event_id))
    .is("background_turn_id", null)
    .select(WAITING_COLUMNS);
  if (error) throw error;
  return ((data ?? []) as WaitingComment[]).sort((a, b) => a.received_at.localeCompare(b.received_at));
}

/** Gives comments a turn never saw back to the inbox. */
async function unclaim(admin: Admin, turnId: string, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  const { error } = await admin
    .from(COMMENTS)
    .update({ background_turn_id: null })
    .eq("background_turn_id", turnId)
    .in("event_id", eventIds)
    .select("event_id");
  if (error) throw error;
}

/** The comments a turn has, oldest first. */
async function claimedBy(admin: Admin, turnId: string): Promise<WaitingComment[]> {
  const { data, error } = await admin.from(COMMENTS).select(WAITING_COLUMNS).eq("background_turn_id", turnId);
  if (error) throw error;
  return ((data ?? []) as WaitingComment[]).sort((a, b) => a.received_at.localeCompare(b.received_at));
}

type TriageFn = (comment: WaitingComment, recent: string[]) => Promise<Triage>;

/**
 * Sorts what waits in a project and gives what needs Tensor to a turn: a thanks reacted to, a
 * request acknowledged at once, and the rest claimed for the turn. Returns what the turn got.
 */
async function pickUp(admin: Admin, voice: ThreadVoice, turnId: string, taskId: string, triage: TriageFn): Promise<WaitingComment[]> {
  const waiting = await waitingComments(admin, taskId);
  if (waiting.length === 0) return [];
  const sorted = await sortComments(admin, voice, waiting, triage);
  const mine = await claim(admin, turnId, sorted.left);
  if (mine.length > 0) await sayAck(voice, turnId, mine, sorted.acks);
  return mine;
}

/** What a running turn is told when more comes in: each thread as it is now, and what is new. */
export function steerText(comments: WaitingComment[], history: Map<string, ThreadLine[]> = new Map()): string {
  const threads = new Map<string, WaitingComment[]>();
  for (const comment of comments) threads.set(comment.thread_id, [...(threads.get(comment.thread_id) ?? []), comment]);
  const listed = [...threads].map(([thread, said]) => {
    const page = said[0].page_title || said[0].page_url;
    const before = (history.get(thread) ?? []).slice(-8);
    const so = before.length > 0 ? `  The thread so far:\n${before.map((line) => `    ${line.who}: ${line.said}`).join("\n")}\n  New, for you:\n` : "";
    return `- Thread ${thread}${page ? ` (${page})` : ""}${said[0].author_name ? `, from ${said[0].author_name}` : ""}:\n${so}${said
      .map((comment) => `  ${comment.comment_id ? `[comment ${comment.comment_id}] ` : ""}"${comment.content.replace(/\n+/g, " ")}"`)
      .join("\n")}`;
  });
  return [
    "New in the threads, while you work:",
    ...listed,
    "",
    `Read these now. Answer what is quick at once with \`${QUALITY_TOOL_COMMAND} say\`; take up what they ask along with what you are doing, or instead of it if they changed their mind. Then carry on, and give these threads their THREAD lines at the end too.`,
  ].join("\n");
}

/**
 * How a turn on comments is run as a conversation: its prompt made when it starts, from everything
 * it has by then; what comes in while it runs given to it there and then. `delivered` is what the
 * turn has seen: anything else it was given is handed on when it ends.
 */
function conversation(admin: Admin, row: BackgroundTurnRow, voice: ThreadVoice, triage: TriageFn, seen: WaitingComment[]) {
  const delivered = new Set(seen.map((comment) => comment.event_id));
  const deps: Partial<BackgroundTurnDeps> = {
    nudges: (wake) => onNudge(row.task_id, wake),
    prepare: async (client) => {
      await client.request("fs/createDirectory", { path: QUALITY_TOOL_DIR, recursive: true }, 15_000).catch(() => undefined);
      await client
        .request("fs/writeFile", { dataBase64: Buffer.from(qualityTool(row.task_id)).toString("base64"), path: QUALITY_TOOL }, 15_000)
        .catch(quietly("Writing the thread command"));
      // The turn may have waited for the account: what came in meanwhile is in it, and each
      // thread as it is now.
      await pickUp(admin, voice, row.id, row.task_id, triage);
      const comments = await claimedBy(admin, row.id);
      if (comments.length === 0) return;
      for (const comment of comments) delivered.add(comment.event_id);
      const [recent, history, about] = await Promise.all([
        recentReactions(admin, row.task_id),
        threadsSoFar(voice, comments),
        remembered(admin, row, comments),
      ]);
      const prompt = commentsPrompt(comments, recent, history, about);
      await admin.from(BACKGROUND).update({ prompt }).eq("id", row.id);
      return prompt;
    },
    tend: async (steer) => {
      await pickUp(admin, voice, row.id, row.task_id, triage);
      const fresh = (await claimedBy(admin, row.id)).filter((comment) => !delivered.has(comment.event_id));
      if (fresh.length === 0) return;
      if (await steer(steerText(fresh, await threadsSoFar(voice, fresh)))) for (const comment of fresh) delivered.add(comment.event_id);
    },
  };
  return { delivered, deps };
}

/**
 * Called after each kept comment. While a turn on the project's comments is queued or running,
 * what came in joins it at once. Otherwise it waits for the owner to stop commenting (not at all
 * when someone is waiting on Tensor), then hands everything waiting to one turn; a later comment
 * that comes in the meantime leaves it to that comment's own call, which waits again. When the
 * turn ends, what came too late for it starts the next one.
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
    triage?: TriageFn;
  } = {},
): Promise<BackgroundTurnRow | null> {
  const quietMs = options.quietMs ?? QUIET_MS;
  const voice = options.voice === undefined ? qualityVoice() : options.voice;
  const triage: TriageFn = options.triage ?? ((comment, recent) => triageComment(voice as ThreadVoice, comment, recent));

  if (voice && (await joinConversation(admin, cloud, taskId, voice, triage, options))) return null;
  if (quietMs > 0 && options.wait !== false) await sleep(quietMs);

  const everything = await waitingComments(admin, taskId);
  if (everything.length === 0) return null;
  const newest = Date.parse(everything.at(-1)?.received_at ?? "");
  if (Number.isFinite(newest) && Date.now() - newest < quietMs - 1_000) return null;
  // A turn may have begun while this waited.
  if (voice && quietMs > 0 && (await joinConversation(admin, cloud, taskId, voice, triage, options))) return null;

  // A thanks or a joke gets a reaction; only what is left needs a turn.
  const sorted = voice ? await sortComments(admin, voice, everything, triage) : { acks: new Map<string, string>(), left: everything };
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
  const mine = await claim(admin, row.id, waiting);
  if (mine.length === 0) {
    await admin.from(BACKGROUND).delete().eq("id", row.id);
    return null;
  }
  if (mine.length !== waiting.length) {
    row.prompt = commentsPrompt(mine, recent, history);
    await admin.from(BACKGROUND).update({ prompt: row.prompt }).eq("id", row.id);
  }

  const since = Date.now();
  if (voice) await sayAck(voice, row.id, mine, sorted.acks);
  const talk = voice ? conversation(admin, row, voice, triage, mine) : null;
  const result = await (options.run ?? ((queued) => runBackgroundTurn(admin, cloud, queued, talk?.deps ?? {})))(row);
  if (!voice || !result || !talk) return row;

  // Answered: what the turn saw. Handed on: what it was given too late to see.
  const had = await claimedBy(admin, row.id);
  const seen = had.filter((comment) => talk.delivered.has(comment.event_id));
  await unclaim(admin, row.id, had.filter((comment) => !talk.delivered.has(comment.event_id)).map((comment) => comment.event_id));
  if (seen.length > 0) {
    await sayHowItWent(voice, row.id, seen, result, since);
    await rememberThreads(admin, voice, row, seen).catch(quietly("Remembering the threads"));
  }
  if ((await waitingComments(admin, taskId)).length > 0) {
    await takeUpComments(admin, cloud, taskId, { ...options, quietMs: 0, voice });
  }
  return row;
}

/**
 * Gives what came in to the turn already going on the project's comments, if there is one: sorted
 * and acknowledged now, and the turn woken to read it. Says whether there was one. When the turn
 * ended in the meantime, what was given to it comes back, for a turn of its own.
 */
async function joinConversation(
  admin: Admin,
  cloud: TensorCloudConfig,
  taskId: string,
  voice: ThreadVoice,
  triage: TriageFn,
  options: Parameters<typeof takeUpComments>[3],
): Promise<boolean> {
  const going = await activeQualityTurn(admin, taskId);
  if (!going) return false;
  const given = await pickUp(admin, voice, going.id, taskId, triage);
  nudgeQualityTurn(taskId);
  if (given.length === 0) return true;
  const still = await activeQualityTurn(admin, taskId);
  if (still?.id === going.id) return true;
  // It ended before it could see these: they start the next one.
  await unclaim(admin, going.id, given.map((comment) => comment.event_id));
  await takeUpComments(admin, cloud, taskId, { ...options, quietMs: 0, voice });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Memory, the same as in Tensor's chats

/** What Tensor remembers for a turn on comments, and the owner's name as the threads show it. */
async function remembered(admin: Admin, row: BackgroundTurnRow, comments: WaitingComment[]): Promise<{ memory: string; owner: string | null }> {
  const [memory, owner] = await Promise.all([
    memoryForElsewhere(admin, {
      conversationId: comments[0].thread_id,
      said: comments.map((comment) => comment.content).join("\n"),
      surface: "quality",
      taskId: row.task_id,
      userId: row.user_id,
    }).catch(() => ""),
    qualityName(admin, row.user_id).catch(() => null),
  ]);
  return { memory, owner };
}

/**
 * Keeps what was said in each thread in this turn as that thread's conversation in Tensor's
 * memory: the comments, and everything Tensor said after them there (its first line, what it said
 * as it went, its answer). Facts are learned from it only when the comments are the owner's.
 */
async function rememberThreads(admin: Admin, voice: ThreadVoice, row: BackgroundTurnRow, comments: WaitingComment[]): Promise<void> {
  const threads = new Map<string, WaitingComment[]>();
  for (const comment of comments) threads.set(comment.thread_id, [...(threads.get(comment.thread_id) ?? []), comment]);
  const owner = await qualityName(admin, row.user_id).catch(() => null);
  await Promise.all(
    [...threads].map(async ([threadId, said]) => {
      const lines = threadLines(await voice.read({ taskId: row.task_id, threadId, userId: row.user_id }).catch(() => null), plainText, 40);
      const first = said[0].content.replace(/\s+/g, " ").slice(0, 400);
      const from = lines.findIndex((line) => line.said === first && line.who !== "Tensor (you)");
      const answer = (from >= 0 ? lines.slice(from) : [])
        .filter((line) => line.who === "Tensor (you)")
        .map((line) => line.said)
        .join("\n");
      if (!answer) return;
      const page = said[0].page_title || said[0].page_url || "the live site";
      await rememberElsewhere(admin, {
        answer,
        conversationId: threadId,
        learn: said.every((comment) => !comment.author_name || (owner !== null && comment.author_name.trim() === owner)),
        said: `In a comment thread on ${page}:\n${said.map((comment) => `${comment.author_name ?? "Someone"}: ${comment.content}`).join("\n")}`,
        surface: "quality",
        taskId: row.task_id,
        turnKey: `${row.id}:${threadId}`,
        userId: row.user_id,
      });
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Tensor's own words in the threads, as it works

const QUALITY_TOOL_DIR = "/data/home/tools";
const QUALITY_TOOL = `${QUALITY_TOOL_DIR}/quality.mjs`;
export const QUALITY_TOOL_COMMAND = `node ${QUALITY_TOOL}`;

/** The command Tensor talks in the threads with, written to its machine before each turn on comments. */
export function qualityTool(taskId: string): string {
  const origin = (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://cencori.com").replace(/\/+$/, "");
  const url = `${origin}/api/tensor/cloud/tasks/${taskId}/quality/say`;
  return `#!/usr/bin/env node
// Written by Cencori before each turn on the site's comments: do not edit.
import { readFileSync } from 'node:fs'
const URL_ = ${JSON.stringify(url)}
const USAGE = [
  'Usage: node ' + process.argv[1] + ' <command>',
  '  say THREAD_ID "message"          Post a message in a comment thread now (or - to read it from stdin)',
  '  react THREAD_ID COMMENT_ID EMOJI  React to a comment',
].join('\\n')
const [command, thread, ...rest] = process.argv.slice(2)
let body
if (command === 'say' && thread && rest.length > 0) {
  const text = rest.length === 1 && rest[0] === '-' ? readFileSync(0, 'utf8') : rest.join(' ')
  body = { text, thread }
} else if (command === 'react' && thread && rest.length === 2) {
  body = { comment: rest[0], emoji: rest[1], thread }
} else {
  console.error(USAGE)
  process.exit(1)
}
let token
try {
  token = readFileSync('/run/tensor/cencori-token', 'utf8').trim()
} catch {
  console.error('This machine has no credential for Tensor.')
  process.exit(1)
}
let response
try {
  response = await fetch(URL_, {
    body: JSON.stringify(body),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(30000),
  })
} catch {
  console.error('Tensor could not be reached. Try again shortly.')
  process.exit(1)
}
const said = await response.json().catch(() => ({}))
if (!response.ok) {
  console.error(typeof said.error === 'string' ? said.error : 'Tensor answered ' + response.status + '.')
  process.exit(1)
}
console.log(command === 'say' ? 'Posted in thread ' + thread + '.' : 'Reacted.')
`;
}

/**
 * Says something in a thread for Tensor, as it works, or reacts to a comment there: only in a
 * thread Tensor is in on this project (one with a comment kept for it).
 */
export async function sayInThread(
  admin: Admin,
  voice: ThreadVoice,
  at: ThreadAt,
  input: { text?: unknown; comment?: unknown; emoji?: unknown },
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!/^[\w-]{1,100}$/.test(at.threadId)) return { error: "That is not a thread id.", ok: false, status: 400 };
  const { data, error } = await admin.from(COMMENTS).select("event_id").eq("task_id", at.taskId).eq("thread_id", at.threadId).limit(1);
  if (error) throw error;
  if ((data ?? []).length === 0) return { error: "Tensor is not in that thread.", ok: false, status: 404 };
  if (typeof input.text === "string") {
    const text = input.text.trim().slice(0, 4000);
    if (!text) return { error: "Say something.", ok: false, status: 400 };
    await voice.reply(at, randomUUID(), text);
    const key = `${at.taskId}:${at.threadId}`;
    spoken.set(key, [...(spoken.get(key) ?? []).filter((one) => one.at > Date.now() - 60 * 60_000), { at: Date.now(), text }]);
    return { ok: true };
  }
  const emoji = typeof input.emoji === "string" ? asReaction(input.emoji) : null;
  if (typeof input.comment !== "string" || !input.comment || !emoji) {
    return { error: `React to a comment with one of: ${REACTIONS.join(" ")}`, ok: false, status: 400 };
  }
  await voice.react(at, input.comment, emoji);
  return { ok: true };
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
  if (comments.length > 0) {
    await sayHowItWent(voice, row.id, comments, result, Date.parse(row.started_at ?? row.created_at) || Date.now());
    await rememberThreads(admin, voice, row, comments).catch(quietly("Remembering the threads"));
  }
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
