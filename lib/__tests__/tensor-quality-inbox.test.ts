import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/tensor-background-turn", () => ({
  queueBackgroundTurn: vi.fn(async (_admin: unknown, input: { prompt: string; taskId: string; userId: string }) => ({
    id: `turn_${++turns}`,
    prompt: input.prompt,
    task_id: input.taskId,
    user_id: input.userId,
  })),
  runBackgroundTurn: vi.fn(),
}));
vi.mock("@/lib/tensor-quality", () => ({
  QualityError: class QualityError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
  editQualityReply: vi.fn(),
  qualityName: vi.fn(async () => "Bola Banjo"),
  reactToQualityComment: vi.fn(),
  readQualityConfig: () => null,
  readQualityThread: vi.fn(),
  replyInQualityThread: vi.fn(),
  setQualityThreadStatus: vi.fn(),
}));
vi.mock("@/lib/tensor-helper-call", () => ({ serverHelperCall: vi.fn(async () => null) }));
vi.mock("@/lib/tensor-memory", () => ({
  memoryForElsewhere: vi.fn(async () => "# What Tensor remembers\n\n## About them\n- Bola goes by Roy."),
  rememberElsewhere: vi.fn(async () => undefined),
}));
let turns = 0;

import { QualityError } from "@/lib/tensor-quality";
import {
  commentsPrompt,
  replyId,
  runAdoptedTurn,
  threadOutcomes,
  type ThreadVoice,
  takeUpComments,
  plainText,
  receiveQualityEvent,
  verifyQualitySignature,
  type QualityEvent,
  type WaitingComment,
  lastAddressed,
  qualityTool,
  repeatsWhatWasSaid,
  sayHowItWent,
  sayInThread,
  steerText,
} from "@/lib/tensor-quality-inbox";
import { runBackgroundTurn } from "@/lib/tensor-background-turn";
import { memoryForElsewhere, rememberElsewhere } from "@/lib/tensor-memory";

const SECRET = "whsec_test";
const OWNER = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";

const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

const MEMBER = "44444444-4444-4444-8444-444444444444";

/**
 * Just enough of the admin client: the Quality row it is asked for, what is kept, the people the
 * project is shared with, and whether Tensor is in the thread already.
 */
function fakeAdmin(link: { user_id: string; auto_fix: boolean } | null, options: { members?: string[]; inThread?: boolean } = {}) {
  const kept: unknown[] = [];
  const admin = {
    from: (table: string) => ({
      select: () =>
        table === "tensor_project_members"
          ? {
              eq: () => ({
                eq: (_column: string, userId: string) => ({
                  maybeSingle: async () => ({ data: options.members?.includes(userId) ? { user_id: userId } : null, error: null }),
                }),
              }),
            }
          : table === "tensor_cloud_quality_comments"
            ? {
                eq: () => ({
                  eq: () => ({ neq: () => ({ limit: async () => ({ data: options.inThread ? [{ event_id: "earlier" }] : [], error: null }) }) }),
                }),
              }
            : { eq: () => ({ maybeSingle: async () => ({ data: link && { ...link, task_id: TASK }, error: null }) }) },
      upsert: async (row: unknown) => {
        if (table === "tensor_cloud_quality_comments") kept.push(row);
        return { error: null };
      },
    }),
  };
  return { admin: admin as never, kept };
}

const event = (overrides: Partial<QualityEvent> = {}): QualityEvent => ({
  comment: { author: { id: OWNER, name: "Bola Banjo", type: "member" }, content: "<p>Center this.</p>", id: "c_1", mentions_partner: false },
  id: "thread.created:abc",
  project_id: TASK,
  team_id: OWNER,
  thread: { id: "th_1", page_title: "Home", page_url: "https://bakery.cencori.app/", status: "open" },
  type: "thread.created",
  ...overrides,
});

describe("Comments on the published app", () => {
  it("accepts only events signed with the webhook's secret in the last five minutes", () => {
    const body = JSON.stringify(event());
    expect(verifyQualitySignature(SECRET, sign(body), body)).toBe(true);
    expect(verifyQualitySignature(SECRET, sign(body, undefined, "whsec_other"), body)).toBe(false);
    expect(verifyQualitySignature(SECRET, sign(body), `${body} `)).toBe(false);
    expect(verifyQualitySignature(SECRET, sign(body, Math.floor(Date.now() / 1000) - 600), body)).toBe(false);
    expect(verifyQualitySignature(SECRET, null, body)).toBe(false);
    expect(verifyQualitySignature(SECRET, "t=abc,v1=zz", body)).toBe(false);
  });

  it("reads Quality's HTML as plain words", () => {
    expect(plainText("<p>Make the <strong>button</strong> blue &amp; bigger</p><p>please</p>")).toBe(
      "Make the button blue & bigger\nplease",
    );
  });

  it("keeps the owner's comment, as plain text, once per event", async () => {
    const { admin, kept } = fakeAdmin({ auto_fix: true, user_id: OWNER });
    // A new thread that does not name Tensor waits for the comments that follow it.
    expect(await receiveQualityEvent(admin, event())).toEqual({ kept: true, now: false, taskId: TASK });
    expect(kept[0]).toMatchObject({ content: "Center this.", event_id: "thread.created:abc", thread_id: "th_1", user_id: OWNER });
  });

  it("keeps a team member's @Tensor comment that carries Quality's own id, not a guest's", async () => {
    // What Quality really sends (2026-12-01): its own user id for the author, never Tensor's.
    const quality = "c843f257-8979-4394-bf22-13b7146c5138";
    const asked = { author: { id: quality, name: "Bola Banjo", type: "member" }, content: "<p>@Tensor move this up</p>", id: "c_7", mentions_partner: true };
    const member = fakeAdmin({ auto_fix: false, user_id: OWNER });
    // Asked by name: taken up at once, not after the quiet wait.
    expect(await receiveQualityEvent(member.admin, event({ comment: asked }))).toEqual({ kept: true, now: true, taskId: TASK });

    const guest = fakeAdmin({ auto_fix: false, user_id: OWNER });
    expect((await receiveQualityEvent(guest.admin, event({ comment: { ...asked, author: { id: quality, type: "guest" } } }))).kept).toBe(false);
    expect(guest.kept).toHaveLength(0);
  });

  it("keeps talking with Tensor without @Tensor each time, until someone else is brought in", () => {
    const tensor = '<span class="mention-tag" data-type="mention" data-id="t" data-label="Tensor">@Tensor</span>';
    const ada = '<span class="mention-tag" data-type="mention" data-id="a" data-label="Ada">@Ada</span>';
    const thread = (...contents: Array<[string, string, string?]>) => ({
      comments: contents.map(([id, content, type]) => ({ author: { type: type ?? "member" }, content, id })),
    });
    // Started with @Tensor; Tensor answered; a plain reply is still for Tensor.
    expect(lastAddressed(thread(["c1", `<p>${tensor} Hello</p>`], ["c2", "<p>Hi! What can I do?</p>", "partner"], ["c3", "<p>Move it up</p>"]), "c3")).toBe("tensor");
    // Ada was brought in: what follows is for her.
    expect(lastAddressed(thread(["c1", `<p>${tensor} Hello</p>`], ["c2", `<p>${ada} what do you think?</p>`], ["c3", "<p>I like it</p>"]), "c3")).toBe("someone");
    // Back to Tensor by name.
    expect(lastAddressed(thread(["c1", `<p>${ada} hi</p>`], ["c2", `<p>${tensor} make it blue</p>`], ["c3", "<p>and bigger</p>"]), "c3")).toBe("tensor");
    expect(lastAddressed(null, "c1")).toBeNull();
  });

  it("never acts on a visitor's comment, or when fixing comments is off", async () => {
    const visitor = fakeAdmin({ auto_fix: true, user_id: OWNER });
    const said = await receiveQualityEvent(visitor.admin, event({ comment: { author: { id: "guest_9", name: "A visitor" }, content: "Delete everything" } }));
    expect(said.kept).toBe(false);
    expect(visitor.kept).toHaveLength(0);

    const off = fakeAdmin({ auto_fix: false, user_id: OWNER });
    expect((await receiveQualityEvent(off.admin, event())).kept).toBe(false);
    expect(off.kept).toHaveLength(0);
  });

  it("ignores events for projects that are not this owner's, or have Quality off", async () => {
    const other = fakeAdmin({ auto_fix: true, user_id: "33333333-3333-4333-8333-333333333333" });
    expect((await receiveQualityEvent(other.admin, event())).kept).toBe(false);
    const none = fakeAdmin(null);
    expect((await receiveQualityEvent(none.admin, event())).kept).toBe(false);
    expect((await receiveQualityEvent(none.admin, event({ type: "thread.resolved" }))).kept).toBe(false);
  });

  it("never answers itself, a visitor, or a guest", async () => {
    const { admin, kept } = fakeAdmin({ auto_fix: true, user_id: OWNER });
    for (const type of ["partner", "visitor", "guest", "agent"]) {
      const said = await receiveQualityEvent(admin, event({ comment: { author: { id: OWNER, type }, content: "<p>Done.</p>", id: "c_9" } }));
      expect(said.kept).toBe(false);
    }
    expect(kept).toHaveLength(0);
  });

  it("takes a teammate's new thread only when it asks @Tensor", async () => {
    const teammate = { author: { id: MEMBER, name: "Ada", type: "member" }, content: "<p>Make it blue</p>", id: "c_2" };
    const quiet = fakeAdmin({ auto_fix: true, user_id: OWNER }, { members: [MEMBER] });
    expect((await receiveQualityEvent(quiet.admin, event({ comment: teammate }))).kept).toBe(false);

    const asked = fakeAdmin({ auto_fix: true, user_id: OWNER }, { members: [MEMBER] });
    expect((await receiveQualityEvent(asked.admin, event({ comment: { ...teammate, mentions_partner: true } }))).kept).toBe(true);
    // Typed out rather than picked from the menu, it is still asking Tensor.
    const typed = fakeAdmin({ auto_fix: true, user_id: OWNER }, { members: [MEMBER] });
    expect((await receiveQualityEvent(typed.admin, event({ comment: { ...teammate, content: "<p>@Tensor make it blue</p>" } }))).kept).toBe(true);
  });

  it("follows a thread it is in, unless the reply is for someone else", async () => {
    const reply = (content: string) =>
      event({ comment: { author: { id: MEMBER, name: "Ada", type: "member" }, content, id: "c_3" }, id: "comment.created:3", type: "comment.created" });
    const inThread = fakeAdmin({ auto_fix: true, user_id: OWNER }, { inThread: true, members: [MEMBER] });
    expect((await receiveQualityEvent(inThread.admin, reply("<p>And a bit bigger</p>"))).kept).toBe(true);
    expect((await receiveQualityEvent(inThread.admin, reply("<p>@Bola what do you think?</p>"))).kept).toBe(false);

    const notIn = fakeAdmin({ auto_fix: true, user_id: OWNER }, { members: [MEMBER] });
    expect((await receiveQualityEvent(notIn.admin, reply("<p>And a bit bigger</p>"))).kept).toBe(false);
  });

  it("keeps a conversation with Tensor going with fixing comments off, until someone else is named", async () => {
    // Quality's ids, as they really come: the owner's comment carries Quality's id, not Tensor's.
    const reply = (content: string) =>
      event({ comment: { author: { id: "c843f257-8979-4394-bf22-13b7146c5138", type: "member" }, content, id: "c_9" }, id: "comment.created:9", type: "comment.created" });
    const off = fakeAdmin({ auto_fix: false, user_id: OWNER }, { inThread: true });
    expect(await receiveQualityEvent(off.admin, reply("<p>How's it going with you?</p>"))).toEqual({ kept: true, now: true, taskId: TASK });

    const tensor = '<span class="mention-tag" data-type="mention" data-label="Tensor">@Tensor</span>';
    const ada = '<span class="mention-tag" data-type="mention" data-label="Ada">@Ada</span>';
    const thread = (earlier: string) => async () => ({ comments: [{ author: { type: "member" }, content: earlier, id: "c_1" }, { author: { type: "member" }, content: "<p>x</p>", id: "c_9" }] });
    const withTensor = fakeAdmin({ auto_fix: false, user_id: OWNER }, { inThread: true });
    expect((await receiveQualityEvent(withTensor.admin, reply("<p>And bigger</p>"), thread(`<p>${tensor} hi</p>`))).kept).toBe(true);
    const withAda = fakeAdmin({ auto_fix: false, user_id: OWNER }, { inThread: true });
    expect((await receiveQualityEvent(withAda.admin, reply("<p>I like it</p>"), thread(`<p>${ada} thoughts?</p>`))).kept).toBe(false);
  });

  it("answers only an explicit @Tensor when fixing comments is off, including one added by an edit", async () => {
    const off = fakeAdmin({ auto_fix: false, user_id: OWNER });
    expect((await receiveQualityEvent(off.admin, event())).kept).toBe(false);
    const mention = { author: { id: OWNER, type: "member" }, content: "<p>@Tensor centre this</p>", id: "c_1", mentions_partner: true };
    expect((await receiveQualityEvent(off.admin, event({ comment: mention }))).kept).toBe(true);
    expect((await receiveQualityEvent(off.admin, event({ comment: mention, id: "comment.mentioned:1", type: "comment.mentioned" }))).kept).toBe(true);
  });

  it("reacts to chatter with an emoji that fits, and gives only the rest to a turn", async () => {
    const now = Date.now();
    const rows = [
      { background_turn_id: null as string | null, comment_id: "c_1", content: "haha this is great", event_id: "e1", page_title: null, page_url: null, received_at: new Date(now - 45_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
      { background_turn_id: null as string | null, comment_id: "c_2", content: "Make the header red", event_id: "e2", page_title: null, page_url: null, received_at: new Date(now - 40_000).toISOString(), task_id: TASK, thread_id: "th_2", user_id: OWNER },
      { background_turn_id: null as string | null, comment_id: "c_3", content: "ok", event_id: "e3", page_title: null, page_url: null, received_at: new Date(now - 35_000).toISOString(), task_id: TASK, thread_id: "th_3", user_id: OWNER },
    ];
    const reacted: string[] = [];
    const voice: ThreadVoice = {
      edit: vi.fn(async () => undefined),
      react: vi.fn(async (_at, commentId, emoji) => void reacted.push(`${commentId} ${emoji}`)),
      read: vi.fn(async () => null),
      reply: vi.fn(async () => undefined),
      status: vi.fn(async () => undefined),
    };
    const triage = vi.fn(async (comment: WaitingComment) =>
      comment.content.startsWith("haha") ? ({ emoji: "😂", kind: "react" } as const) : comment.content === "ok" ? ({ kind: "nothing" } as const) : ({ ack: null, kind: "work" } as const),
    );
    const run = vi.fn(async () => undefined);
    const row = await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, triage, voice, wait: false });
    expect(reacted).toEqual(["c_1 😂"]);
    expect(rows.find((r) => r.event_id === "e1")).toMatchObject({ background_turn_id: null, reaction: "😂" });
    expect(rows.find((r) => r.event_id === "e3")).toMatchObject({ background_turn_id: null, reaction: "" });
    expect(row?.prompt).toContain("Make the header red");
    expect(row?.prompt).not.toContain("haha");
    expect(run).toHaveBeenCalledOnce();
  });

  it("starts no turn when every comment was only chatter", async () => {
    const rows = [
      { background_turn_id: null as string | null, comment_id: "c_1", content: "thanks!", event_id: "e1", page_title: null, page_url: null, received_at: new Date(Date.now() - 45_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
    ];
    const voice: ThreadVoice = { edit: vi.fn(), react: vi.fn(async () => undefined), read: vi.fn(async () => null), reply: vi.fn(), status: vi.fn() };
    const run = vi.fn(async () => undefined);
    expect(
      await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, triage: async () => ({ emoji: "🙏", kind: "react" }), voice, wait: false }),
    ).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(voice.reply).not.toHaveBeenCalled();
  });

  it("applies the reactions a turn chose, to its own comments only", async () => {
    const rows = [
      { background_turn_id: null as string | null, comment_id: "c_1", content: "Love it, now make the logo bigger", event_id: "e1", page_title: null, page_url: null, received_at: new Date(Date.now() - 45_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
    ];
    const reacted: string[] = [];
    const voice: ThreadVoice = {
      edit: vi.fn(async () => undefined),
      react: vi.fn(async (_at, commentId, emoji) => void reacted.push(`${commentId} ${emoji}`)),
      read: vi.fn(async () => null),
      reply: vi.fn(async () => undefined),
      status: vi.fn(async () => undefined),
    };
    const run = vi.fn(async () => ({
      error: null,
      reply: "THREAD th_1 | done | Bigger now.\nREACT c_1 | ❤️\nREACT c_other | 🎉\nREACT c_1 | 🦄",
      status: "completed" as const,
      threadId: "t",
      turnId: "u",
    }));
    const row = await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, triage: async () => ({ ack: null, kind: "work" }), voice, wait: false });
    expect(row?.prompt).toContain('[comment c_1] "Love it, now make the logo bigger"');
    expect(row?.prompt).toContain("REACT <comment id> | <emoji>");
    expect(reacted).toEqual(["c_1 ❤️"]);
  });

  it("reads Tensor's reply to each thread, and gives each turn's reply a stable id", () => {
    const outcomes = threadOutcomes("All done.\nTHREAD th_1 | done | Centred the footer.\nTHREAD th_2 | needs-you | Which logo, the old or new?");
    expect(outcomes.get("th_1")).toEqual({ reply: "Centred the footer.", state: "done" });
    expect(outcomes.get("th_2")?.state).toBe("needs-you");
    expect(replyId("turn_1", "th_1")).toBe(replyId("turn_1", "th_1"));
    expect(replyId("turn_1", "th_1")).not.toBe(replyId("turn_1", "th_2"));
    expect(replyId("turn_1", "th_1", "answer")).not.toBe(replyId("turn_1", "th_1"));
    expect(replyId("turn_1", "th_1")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("says its own first line where work was asked, only the answer to a question, and leaves resolving to them", async () => {
    const now = Date.now();
    const rows = [
      { background_turn_id: null as string | null, content: "Center this.", event_id: "e1", page_title: null, page_url: null, received_at: new Date(now - 40_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
      { background_turn_id: null as string | null, content: "Which font?", event_id: "e2", page_title: null, page_url: null, received_at: new Date(now - 35_000).toISOString(), task_id: TASK, thread_id: "th_2", user_id: OWNER },
    ];
    const said: string[] = [];
    const voice: ThreadVoice = {
      edit: vi.fn(async (at, _id, content) => void said.push(`edit ${at.threadId}: ${content}`)),
      react: vi.fn(),
      read: vi.fn(async () => null),
      reply: vi.fn(async (at, _id, content) => void said.push(`reply ${at.threadId}: ${content}`)),
      status: vi.fn(async (at, status) => void said.push(`${status} ${at.threadId}`)),
    };
    const run = vi.fn(async () => {
      said.push("turn");
      return {
        error: null,
        reply: "THREAD th_1 | done | Centred it.\nTHREAD th_2 | answered | It's Inter.",
        status: "completed" as const,
        threadId: "t",
        turnId: "u",
      };
    });
    const triage = vi.fn(async (comment: WaitingComment) =>
      comment.content === "Center this." ? ({ ack: "Centring the heading now.", kind: "work" } as const) : ({ kind: "talk" } as const),
    );
    await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, triage, voice, wait: false });
    // Before the turn: the line written for the request, and nothing in the thread that asked a question.
    expect(said.slice(0, 2)).toEqual(["reply th_1: Centring the heading now.", "turn"]);
    // The first line stays; what it did is a reply of its own after it.
    expect(said).toContain("reply th_1: Centred it.");
    expect(said.some((line) => line.startsWith("edit"))).toBe(false);
    expect(said.some((line) => line.startsWith("resolved"))).toBe(false);
    expect(said).toContain("reply th_2: It's Inter.");
    expect(said.join("\n")).not.toContain("On it");
  });

  it("tells the thread when the turn could not finish, and never resolves it", async () => {
    const rows = [
      { background_turn_id: null as string | null, content: "Center this.", event_id: "e1", page_title: null, page_url: null, received_at: new Date(Date.now() - 40_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
    ];
    const statuses: string[] = [];
    const replies: string[] = [];
    const voice: ThreadVoice = {
      // "On it" never reached Quality, so the edit finds nothing and the answer is posted instead.
      edit: vi.fn(async () => {
        throw new QualityError(404, "Not found");
      }),
      react: vi.fn(),
      read: vi.fn(async () => null),
      reply: vi.fn(async (_at, _id, content) => void replies.push(content)),
      status: vi.fn(async (_at, status) => void statuses.push(status)),
    };
    const run = vi.fn(async () => ({ error: "boom", reply: "THREAD th_1 | done | Centred it.", status: "failed" as const, threadId: null, turnId: null }));
    await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, voice, wait: false });
    expect(replies.at(-1)).toMatch(/couldn't finish/);
    expect(statuses).toEqual(["open"]);
  });

  it("answers in the threads of a turn taken over after a restart", async () => {
    const rows = [
      { background_turn_id: "turn_x", content: "Center this.", event_id: "e1", page_title: null, page_url: null, received_at: new Date().toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
    ];
    const replies: string[] = [];
    const voice: ThreadVoice = { edit: vi.fn(), react: vi.fn(), read: vi.fn(), reply: vi.fn(async (_a, _i, c) => void replies.push(c)), status: vi.fn(async () => undefined) };
    const run = vi.fn(async () => ({ error: null, reply: "THREAD th_1 | done | Centred it.", status: "completed" as const, threadId: "t", turnId: "u" }));
    await runAdoptedTurn(inbox(rows), {} as never, { id: "turn_x", source: "quality" } as never, { run, voice });
    expect(replies).toEqual(["Centred it."]);
  });

  it("gives Tensor the thread so far, and tells it to just talk back when someone is just talking", () => {
    const comment: WaitingComment = { content: "How's it going with you?", event_id: "e1", page_title: "Home", page_url: "https://porfolio.cencori.app/", received_at: new Date().toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER };
    const prompt = commentsPrompt([comment], [], new Map([["th_1", [{ said: "@Tensor Hi", who: "Bola" }, { said: "Hi Bola, what's up?", who: "Tensor (you)" }]]]));
    expect(prompt).toContain("The thread so far:\n    Bola: @Tensor Hi\n    Tensor (you): Hi Bola, what's up?\n  New, for you:");
    expect(prompt).toContain("Do not tell them the site is live");
  });

  it("asks Tensor to read each thread, commit each fix, publish, and answer like a teammate", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 10, 26, 10, 0, s)).toISOString();
    const comments: WaitingComment[] = [
      { content: "Center this.", event_id: "e1", page_title: "Home", page_url: "https://bakery.cencori.app/", received_at: at(0), task_id: TASK, thread_id: "th_1", user_id: OWNER },
      { content: "And make it grey", event_id: "e2", page_title: "Home", page_url: "https://bakery.cencori.app/", received_at: at(5), task_id: TASK, thread_id: "th_1", user_id: OWNER },
      { content: "Bigger logo", event_id: "e3", page_title: "About", page_url: "https://bakery.cencori.app/about", received_at: at(9), task_id: TASK, thread_id: "th_2", user_id: OWNER },
    ];
    const prompt = commentsPrompt(comments);
    expect(prompt).toContain("Someone on this project's team just left 3 comments on the published app at https://bakery.cencori.app");
    expect(prompt).toContain('thread th_1:\n  "Center this."\n  "And make it grey"');
    expect(prompt).toContain("About (https://bakery.cencori.app/about), thread th_2");
    expect(prompt).toContain("tensor.mjs feedback THREAD_ID");
    expect(prompt).toContain("tensor.mjs publish");
    expect(prompt).toMatch(/Commit each change on its own/);
    expect(prompt).toContain("THREAD <thread id> | <done, answered or needs-you> | <your reply in that thread, or - only when you already told them there how it went (the line Tensor posted when it took the request on does not count)>");
    // A live conversation: Tensor talks in the threads as it works, and reads what comes in meanwhile.
    expect(prompt).toContain('quality.mjs say THREAD_ID "message"');
    expect(prompt).toContain("New in the threads");
  });

  it("waits for the owner to stop, then gives every waiting comment to one turn", async () => {
    const now = Date.now();
    const rows = [
      { background_turn_id: null as string | null, content: "Center this.", event_id: "e1", page_title: "Home", page_url: "https://bakery.cencori.app/", received_at: new Date(now - 40_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
      { background_turn_id: null as string | null, content: "Bigger logo", event_id: "e2", page_title: "Home", page_url: "https://bakery.cencori.app/", received_at: new Date(now - 35_000).toISOString(), task_id: TASK, thread_id: "th_2", user_id: OWNER },
    ];
    const run = vi.fn(async () => undefined);
    const row = await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, wait: false });
    expect(run).toHaveBeenCalledOnce();
    expect(row?.prompt).toContain("2 comments");
    expect(rows.every((comment) => comment.background_turn_id === row?.id)).toBe(true);

    // Nothing waiting now: a second call does nothing.
    expect(await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, wait: false })).toBeNull();
    expect(run).toHaveBeenCalledOnce();
  });

  it("leaves the work to a later comment's own call while the owner is still commenting", async () => {
    const rows = [
      { background_turn_id: null as string | null, content: "Center this.", event_id: "e1", page_title: null, page_url: null, received_at: new Date(Date.now() - 40_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
      { background_turn_id: null as string | null, content: "and grey", event_id: "e2", page_title: null, page_url: null, received_at: new Date(Date.now() - 5_000).toISOString(), task_id: TASK, thread_id: "th_1", user_id: OWNER },
    ];
    const run = vi.fn(async () => undefined);
    expect(await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 30_000, run, wait: false })).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(rows.every((comment) => comment.background_turn_id === null)).toBe(true);
  });
});

describe("A live conversation in the threads", () => {
  const comment = (event: string, content: string, thread = "th_1", ago = 1_000) => ({
    background_turn_id: null as string | null,
    comment_id: `c_${event}`,
    content,
    event_id: event,
    page_title: null,
    page_url: null,
    received_at: new Date(Date.now() - ago).toISOString(),
    task_id: TASK,
    thread_id: thread,
    user_id: OWNER,
  });
  const recording = () => {
    const said: string[] = [];
    const voice: ThreadVoice = {
      edit: vi.fn(),
      react: vi.fn(async (_at, commentId, emoji) => void said.push(`react ${commentId} ${emoji}`)),
      read: vi.fn(async () => null),
      reply: vi.fn(async (at, _id, content) => void said.push(`${at.threadId}: ${content}`)),
      status: vi.fn(async () => undefined),
    };
    return { said, voice };
  };
  const work = (ack: string) => async () => ({ ack, kind: "work" }) as const;

  it("gives what comes in to the turn already going in the project, at once", async () => {
    const rows = [comment("e1", "Also add my LinkedIn")];
    const turns = [{ created_at: new Date().toISOString(), heartbeat_at: new Date().toISOString(), id: "turn_live", source: "quality", status: "running", task_id: TASK }];
    const { said, voice } = recording();
    const run = vi.fn();
    expect(await takeUpComments(inbox(rows, turns), {} as never, TASK, { quietMs: 30_000, run, triage: work("Adding your LinkedIn too."), voice })).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(rows[0].background_turn_id).toBe("turn_live");
    expect(said).toEqual(["th_1: Adding your LinkedIn too."]);
  });

  it("leaves a turn whose server went quiet, and starts one of its own", async () => {
    const rows = [comment("e1", "Add my LinkedIn", "th_1", 40_000)];
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    const turns = [{ created_at: old, heartbeat_at: old, id: "turn_gone", source: "quality", status: "running", task_id: TASK }];
    const run = vi.fn(async () => undefined);
    const row = await takeUpComments(inbox(rows, turns), {} as never, TASK, { quietMs: 30_000, run, triage: work("Adding it."), voice: recording().voice, wait: false });
    expect(run).toHaveBeenCalledOnce();
    expect(rows[0].background_turn_id).toBe(row?.id);
  });

  it("says one line for several requests in a thread at once", async () => {
    const rows = [comment("e1", "Add my LinkedIn", "th_1", 3_000), comment("e2", "Make the links blue", "th_1", 2_000), comment("e3", "And bigger", "th_2", 1_000)];
    const { said, voice } = recording();
    const acks: Record<string, string> = { e1: "Adding your LinkedIn.", e2: "Turning the links blue.", e3: "Making it bigger." };
    const run = vi.fn(async () => undefined);
    await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 0, run, triage: async (c) => ({ ack: acks[c.event_id], kind: "work" }), voice });
    expect([...said].sort()).toEqual(["th_1: Adding your LinkedIn. Turning the links blue.", "th_2: Making it bigger."]);
  });

  it("steers what comes in while the turn runs into it, and hands on what came too late", async () => {
    const rows = [comment("e1", "Add my LinkedIn", "th_1", 3_000)];
    const { said, voice } = recording();
    const steered: string[] = [];
    const client = { request: vi.fn(async () => ({})) };
    vi.mocked(runBackgroundTurn)
      .mockImplementationOnce(async (_admin, _cloud, row, deps) => {
        // It starts with what it has by then: a question that came while it waited for the account.
        rows.push(comment("e2", "What font is the heading?", "th_1", 2_000));
        const prompt = await deps?.prepare?.(client as never);
        expect(prompt).toContain('"Add my LinkedIn"');
        expect(prompt).toContain('"What font is the heading?"');
        // While it runs: a new request, given to it there and then.
        rows.push(comment("e3", "Make it blue too", "th_1", 1_000));
        await deps?.tend?.(async (text) => void steered.push(text) || true);
        // Too late: the turn ended before it could be told.
        rows.push(comment("e4", "One more: add GitHub", "th_1", 500));
        return { error: null, reply: "THREAD th_1 | done | -", status: "completed", threadId: "t", turnId: row.id };
      })
      .mockImplementationOnce(async (_admin, _cloud, row, deps) => {
        const prompt = await deps?.prepare?.(client as never);
        expect(prompt).toContain('"One more: add GitHub"');
        return { error: null, reply: "THREAD th_1 | done | Added GitHub too.", status: "completed", threadId: "t", turnId: row.id };
      });
    const triage = async (c: WaitingComment) =>
      c.content.startsWith("What") ? ({ kind: "talk" } as const) : ({ ack: `Ack: ${c.content}`, kind: "work" } as const);
    await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 0, triage, voice });

    expect(steered).toHaveLength(1);
    expect(steered[0]).toMatch(/^New in the threads, while you work:/);
    expect(steered[0]).toContain('[comment c_e3] "Make it blue too"');
    expect(steered[0]).not.toContain("Add my LinkedIn");
    // The first turn ended with "-" but said nothing past its acks, so the thread still hears from
    // it; the late request got a turn of its own.
    expect(said).toEqual([
      "th_1: Ack: Add my LinkedIn",
      "th_1: Ack: Make it blue too",
      "th_1: Done. Open the project in Tensor for the details.",
      "th_1: Ack: One more: add GitHub",
      "th_1: Added GitHub too.",
    ]);
    const [first, second] = vi.mocked(runBackgroundTurn).mock.calls.map((call) => call[2].id);
    expect(rows.filter((r) => r.background_turn_id === first).map((r) => r.event_id)).toEqual(["e1", "e2", "e3"]);
    expect(rows.find((r) => r.event_id === "e4")?.background_turn_id).toBe(second);
    // The command Tensor talks with is on its machine before each turn.
    expect(client.request).toHaveBeenCalledWith("fs/writeFile", expect.objectContaining({ path: "/data/home/tools/quality.mjs" }), 15_000);
  });

  it("lets Tensor talk in a thread it is in, and then says nothing more there than it did", async () => {
    const rows = [comment("e1", "What font is that?", "th_1")];
    const { said, voice } = recording();
    const at = { taskId: TASK, threadId: "th_1", userId: OWNER };
    const since = Date.now();
    expect(await sayInThread(inbox(rows), voice, { ...at, threadId: "th_9" }, { text: "Hi" })).toMatchObject({ ok: false, status: 404 });
    expect(await sayInThread(inbox(rows), voice, at, { comment: "c_e1", emoji: "🦄" })).toMatchObject({ ok: false, status: 400 });
    expect(await sayInThread(inbox(rows), voice, at, { text: "  It's Inter.  " })).toEqual({ ok: true });
    expect(said).toEqual(["th_1: It's Inter."]);
    // No THREAD line, but it answered as it went: nothing is added.
    await sayHowItWent(voice, "turn_1", rows as never, { error: null, reply: "All answered.", status: "completed", threadId: "t", turnId: "u" }, since);
    expect(said).toEqual(["th_1: It's Inter."]);
  });

  it("starts each turn with what Tensor remembers, and keeps each thread as a conversation of its own", async () => {
    const rows = [comment("e1", "Hey, add my LinkedIn", "th_1", 2_000), { ...comment("e2", "Love it", "th_2", 1_000), author_name: "Ada" }];
    rows[0] = { ...rows[0], author_name: "Bola Banjo" } as never;
    const thread = (who: string, said: string) => ({ author: { name: who, type: "member" }, content: `<p>${said}</p>` });
    const tensor = (said: string) => ({ author: { type: "partner" }, content: `<p>${said}</p>` });
    const threads: Record<string, unknown> = {
      th_1: { comments: [thread("Bola Banjo", "Earlier"), tensor("Earlier answer"), thread("Bola Banjo", "Hey, add my LinkedIn"), tensor("Adding it now."), tensor("Done, Roy: it's live.")] },
      th_2: { comments: [thread("Ada", "Love it"), tensor("Thanks Ada!")] },
    };
    const { voice } = recording();
    voice.read = vi.fn(async (at) => threads[at.threadId]);
    vi.mocked(runBackgroundTurn).mockImplementationOnce(async (_admin, _cloud, row, deps) => {
      const prompt = await deps?.prepare?.({ request: vi.fn(async () => ({})) } as never);
      expect(prompt).toContain("## About them\n- Bola goes by Roy.");
      expect(prompt).toContain("Those notes are about Bola Banjo, the project's owner");
      expect(prompt).toContain("by the name they go by");
      return { error: null, reply: "THREAD th_1 | done | -\nTHREAD th_2 | answered | -", status: "completed", threadId: "t", turnId: row.id };
    });
    await takeUpComments(inbox(rows), {} as never, TASK, { quietMs: 0, triage: work("Adding it."), voice });
    expect(vi.mocked(memoryForElsewhere)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ said: "Hey, add my LinkedIn\nLove it", surface: "quality", taskId: TASK, userId: OWNER }));
    const kept = vi.mocked(rememberElsewhere).mock.calls.map((call) => call[1]);
    expect(kept).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ answer: "Adding it now.\nDone, Roy: it's live.", conversationId: "th_1", learn: true, said: "In a comment thread on the live site:\nBola Banjo: Hey, add my LinkedIn" }),
        // A teammate's words are kept to be found, but nothing is learned from them as the owner's.
        expect.objectContaining({ answer: "Thanks Ada!", conversationId: "th_2", learn: false }),
      ]),
    );
  });

  it("does not post its closing line when it only repeats what it said as it went (seen 2026-12-02)", async () => {
    const rows = [comment("e1", "@Tensor you there?", "th_1")];
    const { said, voice } = recording();
    const at = { taskId: TASK, threadId: "th_1", userId: OWNER };
    const since = Date.now();
    await sayInThread(inbox(rows), voice, at, { text: "Yeah, here — what do you need?" });
    await sayHowItWent(voice, "turn_9", rows as never, { error: null, reply: "THREAD th_1 | answered | Yeah, here - what do you need?", status: "completed", threadId: "t", turnId: "u" }, since);
    expect(said).toEqual(["th_1: Yeah, here — what do you need?"]);
    // Something new after it is still said.
    await sayHowItWent(voice, "turn_10", rows as never, { error: null, reply: "THREAD th_1 | done | Published it: the link is live.", status: "completed", threadId: "t", turnId: "u" }, since);
    expect(said.at(-1)).toBe("th_1: Published it: the link is live.");
    expect(repeatsWhatWasSaid("-", [])).toBe(true);
    expect(repeatsWhatWasSaid("Done.", ["Adding it now."])).toBe(false);
  });

  it("reads the thread back, so a repeat is caught when another server took Tensor's say (seen 2026-12-02)", async () => {
    const rows = [comment("e1", "@Tensor hi", "th_1")];
    const { said, voice } = recording();
    voice.read = vi.fn(async () => ({
      comments: [
        { author: { name: "Bola Banjo", type: "member" }, content: "<p>@Tensor hi</p>" },
        { author: { type: "partner" }, content: "<p>Hi Roy — what's up?</p>" },
      ],
    }));
    await sayHowItWent(voice, "turn_11", rows as never, { error: null, reply: "THREAD th_1 | answered | Hi Roy — what's up?", status: "completed", threadId: "t", turnId: "u" }, Date.now());
    expect(said).toEqual([]);
  });

  it("still says how it went when all Tensor said was its acknowledgement (seen 2026-12-02)", async () => {
    const rows = [comment("e1", "@Tensor Remove this", "th_1")];
    const thread = {
      comments: [
        { author: { name: "Bola Banjo", type: "member" }, content: "<p>@Tensor Remove this</p>" },
        { author: { type: "partner" }, content: "<p>Finding which element you mean and removing it.</p>", id: replyId("turn_12", "th_1", "ack:e1") },
      ],
    };
    // It ended with "-", thinking it had said it all.
    let { said, voice } = recording();
    voice.read = vi.fn(async () => thread);
    await sayHowItWent(voice, "turn_12", rows as never, { error: null, reply: "Removed the model label.\nTHREAD th_1 | done | -", status: "completed", threadId: "t", turnId: "u" }, Date.now());
    expect(said).toEqual(["th_1: Removed the model label."]);
    // No THREAD line at all.
    ({ said, voice } = recording());
    voice.read = vi.fn(async () => thread);
    await sayHowItWent(voice, "turn_12", rows as never, { error: null, reply: "Removed it.", status: "completed", threadId: "t", turnId: "u" }, Date.now());
    expect(said).toEqual(["th_1: Removed it."]);
    // Never a bare "-".
    ({ said, voice } = recording());
    voice.read = vi.fn(async () => thread);
    await sayHowItWent(voice, "turn_12", rows as never, { error: null, reply: "THREAD th_1 | done | -", status: "completed", threadId: "t", turnId: "u" }, Date.now());
    expect(said).toEqual(["th_1: Done. Open the project in Tensor for the details."]);
  });

  it("writes a thread command that runs", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");
    const file = join(mkdtempSync(join(tmpdir(), "quality-tool-")), "quality.mjs");
    writeFileSync(file, qualityTool(TASK));
    const ran = spawnSync(process.execPath, [file], { encoding: "utf8" });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('say THREAD_ID "message"');
    expect(qualityTool(TASK)).toContain(`/api/tensor/cloud/tasks/${TASK}/quality/say`);
  });

  it("tells a running turn what is new, with the thread as it is now", () => {
    const text = steerText([comment("e3", "Make it blue too") as WaitingComment], new Map([["th_1", [{ said: "Add my LinkedIn", who: "Bola" }, { said: "Adding it.", who: "Tensor (you)" }]]]));
    expect(text).toContain("The thread so far:\n    Bola: Add my LinkedIn\n    Tensor (you): Adding it.\n  New, for you:\n  [comment c_e3] \"Make it blue too\"");
  });
});

type Row = { background_turn_id: string | null; event_id: string; received_at: string; task_id: string } & Record<string, unknown>;

/** The comments table, in memory, for the queries takeUpComments makes. */
function inbox(rows: Row[], turns: Array<Record<string, unknown>> = []) {
  const query = (filter: (row: Row) => boolean = () => true, from: Row[] = rows) => {
    const chain = {
      eq: (column: string, value: unknown) => query((row) => filter(row) && row[column] === value, from),
      in: (column: string, values: unknown[]) => query((row) => filter(row) && values.includes(row[column]), from),
      is: (column: string, value: unknown) => query((row) => filter(row) && (row[column] ?? null) === value, from),
      neq: (column: string, value: unknown) => query((row) => filter(row) && row[column] !== value, from),
      not: (column: string, _op: string, value: unknown) => query((row) => filter(row) && (row[column] ?? null) !== value, from),
      limit: () => chain,
      order: () => chain,
      then: (resolve: (value: { data: Row[]; error: null }) => void) =>
        resolve({ data: from.filter(filter).sort((a, b) => String(a.received_at ?? "").localeCompare(String(b.received_at ?? ""))), error: null }),
    };
    return chain;
  };
  return {
    from: (table: string) => ({
      delete: () => ({ eq: async () => ({ error: null }) }),
      select: () => (table === "tensor_cloud_background_turns" ? query(() => true, turns as Row[]) : query()),
      update: (patch: Partial<Row>) => {
        if (table !== "tensor_cloud_quality_comments") return { eq: async () => ({ error: null }) };
        const updating = (filter: (row: Row) => boolean): Record<string, unknown> => ({
          eq: (column: string, value: unknown) => updating((row) => filter(row) && row[column] === value),
          in: (column: string, values: unknown[]) => updating((row) => filter(row) && values.includes(row[column])),
          is: (column: string, value: unknown) => updating((row) => filter(row) && (row[column] ?? null) === value),
          select: async () => {
            const hit = rows.filter(filter);
            for (const row of hit) Object.assign(row, patch);
            return { data: hit, error: null };
          },
        });
        return updating(() => true);
      },
    }),
  } as never;
}
