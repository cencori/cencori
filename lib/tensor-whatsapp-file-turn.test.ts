import { beforeEach, describe, expect, it, vi } from "vitest";

/* A document or spreadsheet asked for on WhatsApp, through the chat's own route: it goes there as a file. */

const CHAT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const USER = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
type Asked = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
let calls: { name: string; args: object }[] = [];
let refused = false;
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
    const call = calls.shift();
    const delta = call ? { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "Here it is." };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: call ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  },
}));
vi.mock("@/lib/tensor-shared-whatsapp", async (real) => ({ ...(await real<object>()), liveSharedNumber: async () => ({ phone: "234", phoneNumberId: "n" }) }));
vi.mock("@/lib/channels/whatsapp", async (real) => ({
  ...(await real<object>()),
  uploadMedia: async (_c: unknown, _t: string, file: { name: string }) => {
    if (refused) throw new Error("no");
    return `id:${file.name}`;
  },
}));
vi.mock("@/lib/tensor-research-export", () => ({ reportPdf: async () => Buffer.from("%PDF"), reportDocx: async () => Buffer.from("PK") }));
vi.mock("@/lib/tensor-documents", async (real) => ({
  ...(await real<object>()),
  createDocument: async (_: unknown, doc: { title: string; body: string }) => ({ id: "d1", ...doc }),
  findDocument: async (_: unknown, _u: string, _c: string, asked: string) => (asked === "Audit" ? { id: "d1", title: "Audit", body: "Fine." } : null),
}));
// First, so its imports are the stand-ins above.
await import("@/app/api/tensor/chats/[chatId]/messages/route");
const { answerOnChannel } = await import("@/lib/tensor-bot-channels");
const say = async (takes = true) => {
  const files: string[] = [];
  const answer = await answerOnChannel(nothing() as never, { user_id: USER, plain_chat_id: CHAT }, "write the audit", undefined, undefined, takes ? { onFile: (_, file) => void files.push(file.name) } : {});
  return { answer, files };
};
const told = () => String(asked.at(-1)!.messages.findLast((one) => one.role === "tool")!.content);
const tools = () => asked[0]!.tools!.map((one) => one.function.name);

describe("a file made on WhatsApp", () => {
  beforeEach(() => {
    asked = [];
    calls = [];
    looks = [];
    history = [];
    refused = false;
    process.env.META_SYSTEM_USER_TOKEN = "t";
  });

  it("goes there as a file, and Tensor is told so rather than of a card", async () => {
    calls = [{ name: "write_document", args: { title: "Audit", body: "Fine." } }];
    expect(await say()).toEqual({ answer: "Here it is.", files: ["Audit.pdf"] });
    expect(told()).toContain("Audit.pdf, goes to them there right under your words");
    expect(told()).not.toContain("A card for it shows");
  });

  it("is never said to be sent when WhatsApp did not take it", async () => {
    refused = true;
    calls = [{ name: "write_document", args: { title: "Audit", body: "Fine." } }];
    expect((await say()).files).toEqual([]);
    expect(told()).toContain("could not be sent there");
  });

  it("can be asked for again, in Word", async () => {
    calls = [{ name: "send_file", args: { file: "Audit", format: "docx" } }];
    expect((await say()).files).toEqual(["Audit.docx"]);
    expect(tools()).toContain("send_file");
  });

  it("is not promised where files cannot go back", async () => {
    calls = [{ name: "write_document", args: { title: "Audit", body: "Fine." } }];
    expect((await say(false)).files).toEqual([]);
    expect(tools()).not.toContain("send_file");
    expect(told()).toContain("in the Tensor app");
  });
});
