import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/*
 * What they send while it is answering, through the route itself: it stops to read it, what it had
 * said stays above their message, and what it says next goes below, live and when read again.
 */

const CHAT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const USER = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
type Kept = { id: string; role: string; content: string; status: string; created_at: string };
type Step = { say?: string; think?: string; call?: [string, Record<string, unknown>]; they?: string };

let script: Step[][] = [];
let asked: { messages: { role: string; content: unknown }[] }[] = [];
let kept: Kept[] = [];
const runTensorTool = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", () => ({ waitUntil: () => undefined }));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<object>()), readTensorCloudConfig: () => ({ taskTokenSecret: "only-for-this-test" }) }));
/** A database that knows only this conversation's messages. */
const nothing = (rows: () => unknown = () => null): unknown =>
  new Proxy(() => undefined, {
    get: (_, key) =>
      key === "rpc"
        ? async () => ({ data: { allowed: true, reservation_id: "r1", plan: "pro", model_policy: "frontier" }, error: null })
        : key === "from"
          ? (table: string) => nothing(table === "tensor_chat_messages" ? () => kept.filter((one) => one.role === "user") : undefined)
          : key === "then"
            ? (done: (value: unknown) => void) => done({ data: rows(), error: null, count: 0 })
            : nothing(rows),
    apply: () => nothing(rows),
  });
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: nothing }));
vi.mock("@/lib/tensor-data", async (real) => ({ ...(await real<object>()), authenticateTensorDataRequest: async () => ({ admin: nothing(), user: { id: USER, email: "a@b.c", user_metadata: {} } }) }));
vi.mock("@/lib/tensor-billing", async (real) => ({ ...(await real<object>()), getTensorBillingSnapshot: async () => ({}) }));
vi.mock("@/lib/tensor-chats", async (real) => ({
  ...(await real<object>()),
  readPlainChat: async () => ({ id: CHAT, user_id: USER, title: "Replies", model: null, project_task_id: null, bot_id: null }),
  readPlainMessages: async () => [],
  readTraces: async () => new Map(),
  addPlainMessage: async (_: unknown, message: { role: string; content: string; status?: string; createdAt?: string }) => {
    await new Promise((done) => setTimeout(done, 3));
    const row = { id: `m${kept.length + 1}`, role: message.role, content: message.content, status: message.status ?? "complete", created_at: message.createdAt ?? new Date().toISOString() };
    kept.push(row);
    return row;
  },
  updatePlainChat: async () => undefined,
  saveTrace: async () => undefined,
}));
vi.mock("@/lib/tensor-connectors", async (real) => ({
  ...(await real<object>()),
  signedOutApps: async () => [],
  servedTensorConnections: async () => [
    { id: "c1", slug: "gmail", name: "Gmail", owner: {}, state: { toolkit: "gmail", account_id: null }, version: null, operations: [{ name: "send_email", method: "POST", path: "", pathParams: [], parameters: { type: "object", properties: {} } }] },
  ],
  runTensorTool,
}));
vi.mock("@/app/api/tensor/inference/v1/[...path]/route", () => ({
  POST: async (request: Request) => {
    asked.push(await request.json());
    const steps = script.shift() ?? [{ say: "Anything else?" }];
    const text = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          let gone = false;
          const put = (chunk: object) => {
            try {
              controller.enqueue(text.encode(`data: ${JSON.stringify(chunk)}\n\n`));
            } catch {
              gone = true;
            }
          };
          for (const step of steps) {
            if (gone) return;
            if (step.they) await post({ content: step.they, hold: true });
            if (step.think) put({ choices: [{ delta: { reasoning_content: step.think } }] });
            if (step.say) put({ choices: [{ delta: { content: step.say } }] });
            if (step.call) put({ choices: [{ delta: { tool_calls: [{ index: 0, id: `t${asked.length}`, type: "function", function: { name: step.call[0], arguments: JSON.stringify(step.call[1]) } }] } }] });
            await new Promise((done) => setTimeout(done, 5));
          }
          put({ choices: [{ delta: {}, finish_reason: "stop" }] });
          try {
            controller.close();
          } catch {
            // Stopped to read what they sent.
          }
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
}));
const { POST } = await import("@/app/api/tensor/chats/[chatId]/messages/route");

function post(body: object) {
  return POST(new NextRequest(`https://cencori.test/api/tensor/chats/${CHAT}/messages`, { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify(body) }), {
    params: Promise.resolve({ chatId: CHAT }),
  });
}
async function send(content: string, splits = true) {
  const body = await (await post({ content, ...(splits ? { splits } : {}) })).text();
  const lines = body.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; text?: string; ids?: string[]; message?: { content: string } });
  expect(body).toContain('"type":"done"');
  return lines;
}
/** The conversation as it is read again: by when each was sent or first showed. */
const conversation = () => [...kept].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((one) => `${one.role === "user" ? "me" : "tea"}: ${one.content.trim()}`);
const types = (lines: { type: string }[]) => lines.map((line) => line.type).filter((type, index, all) => type !== all[index - 1]);

describe("what they send while it is answering", () => {
  beforeEach(() => {
    script = [];
    asked = [];
    kept = [];
    runTensorTool.mockReset().mockResolvedValue({ ok: true, data: { sent: true } });
  });

  it("stands between what was said before it and what answers it", async () => {
    script = [
      [{ say: "Let me read the two chats properly before I write a word to either of them.\n\n" }, { say: "Roy first" }, { they: "Wait." }, { say: ", then Ada.\n\nRoy gets" }, { say: ": hello." }],
      [{ say: "Holding, nothing sent." }],
    ];
    const lines = await send("Respond for me.");
    expect(conversation()).toEqual(["me: Respond for me.", "tea: Let me read the two chats properly before I write a word to either of them.\n\nRoy first, then Ada.", "me: Wait.", "tea: Holding, nothing sent."]);
    // Live: the first stretch is closed before their message is taken, and only then the next words.
    expect(types(lines)).toEqual(["message", "delta", "split", "took", "delta", "done"]);
    expect(lines.at(-1)!.message!.content).toBe("Holding, nothing sent.");
    // It knows what it had said, and what they said.
    const last = asked[1]!.messages.slice(-2);
    expect(last[0]).toMatchObject({ role: "assistant", content: expect.stringContaining("then Ada.") });
    expect(String(last[1]!.content)).toMatch(/^Wait\./);
  });

  it("is read at once while it is still thinking, with nothing to split", async () => {
    script = [[{ think: "Hmm" }, { they: "Just respond to Roy." }, { think: "both of them" }, { say: "Here are both." }], [{ say: "Only Roy, then." }]];
    const lines = await send("Respond for me.");
    expect(conversation()).toEqual(["me: Respond for me.", "me: Just respond to Roy.", "tea: Only Roy, then."]);
    expect(lines.some((line) => line.type === "split")).toBe(false);
  });

  it("leaves out words they had not seen when they wrote, rather than show them below", async () => {
    script = [[{ say: "Friday at" }, { they: "And where?" }, { say: " noon." }], [{ say: "Friday at noon, at Buka." }]];
    await send("When is it?");
    expect(conversation()).toEqual(["me: When is it?", "me: And where?", "tea: Friday at noon, at Buka."]);
  });

  it("holds back what had not begun: nothing is sent once they said wait", async () => {
    script = [[{ say: "Let me look at what the two of you said last, so it sounds like you and not like me." }, { call: ["use_app", { app: "Gmail", action: "send_email", input: {} }] }, { they: "Wait." }], [{ say: "Holding." }]];
    await send("Email Roy.");
    expect(runTensorTool).not.toHaveBeenCalled();
    expect(conversation()).toEqual(["me: Email Roy.", "tea: Let me look at what the two of you said last, so it sounds like you and not like me.", "me: Wait.", "tea: Holding."]);
  });

  it("still never shows a claim that is not true, when they write in the middle of it", async () => {
    script = [[{ say: "Reading it.\n\nI've sent it to Roy." }, { they: "Wait." }, { say: "\n\nAnything else?" }], [{ say: "Holding, nothing went out." }]];
    vi.stubGlobal("fetch", async () => Response.json({ choices: [{ message: { content: "FALSE" } }] }));
    await send("Reply to Roy.").finally(() => vi.unstubAllGlobals());
    expect(conversation().join("\n")).not.toContain("sent it to Roy");
    expect(conversation().slice(-2)).toEqual(["me: Wait.", "tea: Holding, nothing went out."]);
  });

  it("stays one answer for apps that cannot split it", async () => {
    script = [[{ say: "Let me look at what the two of you said last, so it sounds like you." }, { they: "Wait." }], [{ say: "Holding." }]];
    const lines = await send("Respond for me.", false);
    expect(lines.some((line) => line.type === "split")).toBe(false);
    expect(lines.at(-1)!.message!.content).toBe("Let me look at what the two of you said last, so it sounds like you.\n\nHolding.");
  });
});
