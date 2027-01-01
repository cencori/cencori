import { Document, Packer, Paragraph, TextRun } from "docx";
import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OLD } from "@/lib/tensor-document-doc.fixture";

/* Their own Word file, sent and changed, through the chat's own route: it stays their file. */

const CHAT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const USER = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
type Asked = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
let calls: { name: string; args: object }[] = [];
let went: { bytes: Uint8Array; name: string }[] = [];
let asked: Asked[] = [];
let looks: (string | null)[] = [];
let history: object[] = [];
const stored = new Map<string, Uint8Array>();
/** The one document there is, as its table has it. */
let kept: Record<string, unknown> | null = null;
const FILES = [
  { key: "chats/c/one/Contract.docx", name: "Contract.docx", type: "" },
  { key: "chats/c/two/Old.doc", name: "Old deal.doc", type: "application/msword" },
];
const rows = (table: string): unknown => {
  let answer: unknown = table === "tensor_chat_messages" ? [{ files: FILES }] : kept;
  const query: Record<string, unknown> = {};
  const same = () => query;
  for (const name of ["select", "eq", "not", "is", "order", "limit", "single", "maybeSingle"]) query[name] = same;
  query.insert = (row: object) => ((answer = kept = { created_at: "2026-12-31T00:00:00Z", id: "3f2504e0-4f89-41d3-9a0c-0305e82c3309", updated_at: "2026-12-31T00:00:00Z", ...row }), query);
  query.update = (row: object) => ((answer = kept = { ...kept, ...row }), query);
  query.then = (done: (value: unknown) => void) => done({ data: answer, error: null });
  return query;
};

vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", () => ({ waitUntil: () => undefined }));
const nothing = (): unknown =>
  new Proxy(() => undefined, {
    get: (_, key) =>
      key === "rpc" ? async () => ({ data: { allowed: true, reservation_id: "r1", plan: "pro", model_policy: "frontier" }, error: null }) : key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null, count: 0 }) : nothing(),
    apply: () => nothing(),
  });
const admin = () =>
  new Proxy(nothing() as object, { get: (_, key) => (key === "from" ? (table: string) => (["tensor_chat_messages", "tensor_documents"].includes(table) ? rows(table) : (nothing() as () => unknown)()) : (nothing() as Record<string | symbol, unknown>)[key]) });
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: admin }));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<object>()), readTensorCloudConfig: () => ({ taskTokenSecret: "only-for-this-test".repeat(3) }) }));
vi.mock("@/lib/tensor-billing", async (real) => ({ ...(await real<object>()), getTensorBillingSnapshot: async () => ({}) }));
vi.mock("@/lib/storage/files", () => ({
  putFile: async (_: string, key: string, bytes: Uint8Array) => (stored.set(key, bytes), { error: null }),
  getFile: async (_: string, key: string) => (stored.has(key) ? new Response(stored.get(key) as Uint8Array<ArrayBuffer>) : null),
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
  uploadMedia: async (_c: unknown, _t: string, file: { bytes: Uint8Array; name: string }) => {
    went.push({ bytes: file.bytes, name: file.name });
    return `id:${file.name}`;
  },
}));
// First, so its imports are the stand-ins above.
await import("@/app/api/tensor/chats/[chatId]/messages/route");
const { answerOnChannel } = await import("@/lib/tensor-bot-channels");
const say = async () => {
  const files: string[] = [];
  const answer = await answerOnChannel(admin() as never, { user_id: USER, plain_chat_id: CHAT }, "change the fee", undefined, undefined, { onFile: (_, file) => void files.push(file.name) });
  return { answer, files };
};
const told = () => String(asked.at(-1)!.messages.findLast((one) => one.role === "tool")!.content);

describe("a Word file they sent", () => {
  beforeEach(async () => {
    asked = [];
    calls = [];
    looks = [];
    history = [];
    went = [];
    kept = null;
    process.env.META_SYSTEM_USER_TOKEN = "t";
    const file = new Document({
      sections: [{ children: [new Paragraph({ children: [new TextRun({ bold: true, color: "C00000", text: "ACME LIMITED" })] }), new Paragraph({ children: [new TextRun("The fee is "), new TextRun({ highlight: "yellow", text: "500" }), new TextRun(" a month.")] })] }],
    });
    stored.set(FILES[0]!.key, new Uint8Array(await Packer.toBuffer(file)));
  });
  const words = async (bytes: Uint8Array) => (await JSZip.loadAsync(bytes)).file("word/document.xml")!.async("string");

  it("is opened as a document, changed, and goes back as the same file", async () => {
    calls = [
      { name: "write_document", args: { file: "Contract.docx", title: "Contract" } },
      { name: "write_document", args: { changes: [{ find: "500", put: "650" }], document: "3f2504e0-4f89-41d3-9a0c-0305e82c3309", title: "Contract" } },
    ];
    await say();
    const results = asked.at(-1)!.messages.filter((one) => one.role === "tool").map((one) => String(one.content));
    expect(results[0]).toContain("The fee is 500 a month.");
    expect(kept).toMatchObject({ body: "**ACME LIMITED**\n\nThe fee is 650 a month.", source: { key: FILES[0]!.key, name: "Contract.docx" }, title: "Contract" });
    expect(went.at(-1)!.name).toBe("Contract.docx");
    const xml = await words(went.at(-1)!.bytes);
    expect(xml).toMatch(/<w:highlight w:val="yellow"\/>(?:<w:highlightCs[^>]*>)?<\/w:rPr><w:t xml:space="preserve">650</);
    expect(xml).toContain('<w:color w:val="C00000"/>');
  });

  it("of the older kind goes back as a .docx, and theirs is left as it was", async () => {
    stored.set(FILES[1]!.key, new Uint8Array(OLD));
    calls = [{ name: "write_document", args: { changes: [{ find: "paid monthly", put: "paid weekly" }], file: "Old deal.doc", title: "Old deal" } }];
    await say();
    expect(kept).toMatchObject({ source: { key: `${FILES[1]!.key}.docx`, name: "Old deal.docx" } });
    expect(went.at(-1)!.name).toBe("Old deal.docx");
    const xml = await words(went.at(-1)!.bytes);
    expect(xml).toContain("weekly");
    expect(xml).toContain('<w:color w:val="193C66"/>');
    expect(Buffer.from(stored.get(FILES[1]!.key)!).equals(OLD)).toBe(true);
  });

  it("is left as it was when the words to change are not in it", async () => {
    calls = [{ name: "write_document", args: { changes: [{ find: "The price", put: "The cost" }], file: "Contract", title: "Contract" } }];
    expect((await say()).files).toEqual([]);
    expect(kept).toBeNull();
    expect(told()).toContain("is not in the document as it is now");
  });

  it("has a picture they sent put in it, which becomes the document's own", async () => {
    const png = await (await import("sharp")).default({ create: { background: "#369", channels: 3, height: 20, width: 40 } }).png().toBuffer();
    stored.set(`chats/${CHAT}/logo.png`, new Uint8Array(png));
    calls = [{ name: "write_document", args: { body: `![Our logo](https://cencori.com/api/files/tensor-images/chats/${CHAT}/logo.png)\n\nHello.\n\n![x](https://elsewhere.test/a.png)`, title: "Letter" } }];
    await say();
    expect((kept as { body: string } | null)?.body).toMatch(/^!\[Our logo\]\(image:[0-9a-f]{32}-40x20\)\n\nHello\./);
    expect(told()).toContain("1 of the pictures could not be put in");
  });
});
