import { beforeEach, describe, expect, it, vi } from "vitest";

/* A picture from WhatsApp through the chat's own route: looked at, and still known a message later. */

const CHAT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const USER = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
const URL_OF = "https://cencori.com/api/files/tensor-images/chats/c1/p1.jpg";
type Asked = { messages: { role: string; content: unknown }[] };
let asked: Asked[] = [];
let looks: (string | null)[] = [];
let history: object[] = [];
const stored = new Map<string, string>();

vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", () => ({ waitUntil: () => undefined }));
const nothing = (): unknown =>
  new Proxy(() => undefined, {
    get: (_, key) =>
      key === "rpc" ? async () => ({ data: { allowed: true, reservation_id: "r1", plan: "pro", model_policy: "frontier" }, error: null }) : key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null, count: 0 }) : nothing(),
    apply: () => nothing(),
  });
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: nothing }));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<object>()), readTensorCloudConfig: () => ({ taskTokenSecret: "only-for-this-test".repeat(3) }) }));
vi.mock("@/lib/tensor-billing", async (real) => ({ ...(await real<object>()), getTensorBillingSnapshot: async () => ({}) }));
vi.mock("@/lib/storage/files", () => ({
  putFile: async (_: string, key: string, bytes: Uint8Array) => (stored.set(key, new TextDecoder().decode(bytes)), { error: null }),
  getFile: async (_: string, key: string) => (stored.has(key) ? new Response(stored.get(key)) : null),
  fileUrl: (bucket: string, key: string) => `https://cencori.com/api/files/${bucket}/${key}`,
}));
vi.mock("@/lib/tensor-chats", async (real) => ({
  ...(await real<object>()),
  readPlainChat: async () => ({ id: CHAT, user_id: USER, title: "Food", model: null, project_task_id: null, bot_id: null }),
  readPlainMessages: async () => history,
  readTraces: async () => new Map(),
  addPlainMessage: async (_: unknown, message: object) => ({ id: "m-new", status: "complete", created_at: new Date().toISOString(), ...message }),
  updatePlainChat: async () => undefined,
  saveTrace: async () => undefined,
}));
vi.mock("@/lib/tensor-connectors", async (real) => ({ ...(await real<object>()), signedOutApps: async () => [], servedTensorConnections: async () => [] }));
vi.mock("@/app/api/tensor/inference/v1/[...path]/route", () => ({
  POST: async (request: Request) => {
    const body = (await request.json()) as Asked & { stream?: boolean };
    if (Array.isArray(body.messages[0]!.content)) {
      const shows = looks.shift();
      return shows ? Response.json({ choices: [{ message: { content: shows } }] }) : new Response("no", { status: 500 });
    }
    asked.push(body);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Nice." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  },
}));
// First, so its imports are the stand-ins above.
await import("@/app/api/tensor/chats/[chatId]/messages/route");
const { answerOnChannel } = await import("@/lib/tensor-bot-channels");
const jpeg = { bytes: new TextEncoder().encode("jpeg").buffer as ArrayBuffer, mimeType: "image/jpeg", kind: "image" as const, caption: null, filename: null };
const say = (text: string, more: object = {}) => answerOnChannel(nothing() as never, { user_id: USER, plain_chat_id: CHAT }, text, undefined, undefined, more);
const lastWords = () => String(asked.at(-1)!.messages.findLast((one) => one.role === "user")!.content);

describe("a picture sent on WhatsApp", () => {
  beforeEach(() => {
    asked = [];
    looks = [];
    history = [];
    stored.clear();
  });

  it("is looked at, twice when the first look fails", async () => {
    looks = [null, "A red gown on a hanger, tagged N45,000."];
    expect(await say("", { files: [jpeg] })).toBe("Nice.");
    expect(lastWords()).toContain("A red gown on a hanger, tagged N45,000.");
  });

  it("is a file when it is one, with its words", async () => {
    await say("summarise", { files: [{ ...jpeg, bytes: new TextEncoder().encode("Rent is due in May.").buffer as ArrayBuffer, mimeType: "text/plain", kind: "document", filename: "lease.txt" }] });
    expect(lastWords()).toContain("summarise");
    expect(lastWords()).toContain('File "lease.txt"');
  });

  it("is still known when they ask about it in the next message", async () => {
    stored.set("chats/c1/p1.jpg.txt", "A red gown on a hanger, tagged N45,000.");
    history = [
      { id: "u1", chat_id: CHAT, role: "user", content: "(Sent an image.)", images: [URL_OF], status: "complete", created_at: new Date(Date.now() - 60_000).toISOString() },
      { id: "a1", chat_id: CHAT, role: "assistant", content: "Nice.", status: "complete", created_at: new Date(Date.now() - 50_000).toISOString() },
    ];
    await say("how much is this?");
    expect(JSON.stringify(asked.at(-1)!.messages)).toContain("tagged N45,000");
  });

  it("is owned up to when it did not open", async () => {
    await say("see this", { missed: 1 });
    expect(String(asked.at(-1)!.messages[0]!.content)).toContain("could not be opened");
  });
});
