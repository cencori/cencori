import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const went = vi.hoisted(() => [] as string[]);
const refuse = vi.hoisted(() => ({ upload: "", send: "" }));
vi.mock("@/lib/channels/whatsapp", () => ({
  uploadMedia: async (_c: unknown, _t: string, file: { name: string; mimeType: string }) => {
    if (refuse.upload === file.name) throw new Error("no");
    return `id:${file.name}:${file.mimeType}`;
  },
  sendMedia: async (_c: unknown, _t: string, _to: string, file: { name: string }) => {
    if (refuse.send === file.name) throw new Error("no");
    went.push(file.name);
    return `wamid:${file.name}`;
  },
  sendText: async (_c: unknown, _t: string, _to: string, text: string) => (went.push(text), 1),
}));
vi.mock("@/lib/tensor-shared-whatsapp", () => ({ liveSharedNumber: async () => ({ phone: "234", phoneNumberId: "number" }) }));
const project = vi.hoisted(() => ({ files: [] as Array<{ path: string; at: number; text?: string }>, down: false }));
vi.mock("@/lib/tensor-bot-computer", () => ({
  WORKSPACE: "/data/repo",
  onComputer: async (_a: unknown, _u: string, _t: string, work: (client: unknown) => unknown) => {
    if (project.down) throw new Error("asleep");
    return work({ request: async (_: string, { path }: { path: string }) => ({ dataBase64: Buffer.from(project.files.find((one) => `/data/repo/${one.path}` === path)?.text ?? "x").toString("base64") }) });
  },
  run: async () => ({ exitCode: 0, stderr: "", stdout: project.files.map((one) => `${one.at / 1000}\t10\t${one.path}\n`).join("") }),
}));
vi.mock("@/lib/tensor-research-export", () => ({ reportPdf: async () => Buffer.from("%PDF"), reportDocx: async () => Buffer.from("PK") }));

const { chosen, documentFile, findFiles, isCalled, namedIn, readyFiles, readyFromWork } = await import("@/lib/tensor-whatsapp-files");
const { reachOnWhatsApp } = await import("@/lib/tensor-channels");
const { whatsAppLook, workPrompt } = await import("@/lib/tensor-project-work");

const NOW = Date.parse("2026-12-31T10:35:00Z");
const job = { user_id: "them", started_at: "2026-12-31T10:35:00Z" };
const file = (name: string) => ({ name, bytes: new Uint8Array([1]) });

beforeEach(() => {
  went.length = 0;
  Object.assign(refuse, { upload: "", send: "" });
  Object.assign(project, { files: [], down: false });
  process.env.META_SYSTEM_USER_TOKEN = "token";
});

describe("which of a project's files are sent", () => {
  const there = [{ path: "out/Audited.xlsx", at: NOW + 60_000 }, { path: "report.docx", at: NOW + 50_000 }, { path: "scratch.csv", at: NOW + 40_000 }, { path: "old.xlsx", at: NOW - 60_000 }];
  it("those opened for them and named in the answer, once each", () => {
    expect(chosen(there, { shown: ["out/Audited.xlsx"], named: ["Audited.xlsx", "report.docx"], since: NOW })).toEqual(["out/Audited.xlsx", "report.docx"]);
  });
  it("what the work made since it began, when it opened and named none", () => {
    expect(chosen(there, { shown: [], named: [], since: NOW })).toEqual(["out/Audited.xlsx", "report.docx", "scratch.csv"]);
  });
  it("finds names in an answer, spaces and folders included, never an address", () => {
    expect(namedIn("Made `June 2026 audit.xlsx` and out/report.pdf. See https://a.com/terms.pdf and index.html.")).toEqual(["June 2026 audit.xlsx", "out/report.pdf"]);
  });
});

describe("files from work", () => {
  it("both the workbook and the report reach WhatsApp's hands, Markdown as a PDF", async () => {
    project.files = [{ path: "audit.xlsx", at: NOW + 1000 }, { path: "audit-report.md", at: NOW + 1000, text: "# Audit" }];
    const { ready, missed } = await readyFromWork({} as never, job, "task", "Done.", ["audit.xlsx", "audit-report.md"]);
    expect(ready.map((one) => one.name)).toEqual(["audit.xlsx", "audit report.pdf"]);
    expect(missed).toEqual([]);
  });
  it("names what could not be fetched, so it is not said to be attached", async () => {
    project.down = true;
    expect(await readyFromWork({} as never, job, "task", "Done.", ["out/audit.xlsx"])).toEqual({ ready: [], missed: ["audit.xlsx"] });
  });
  it("names what WhatsApp refused, or does not take", async () => {
    refuse.upload = "a.pdf";
    const { ready, missed } = await readyFiles({} as never, [file("a.pdf"), file("b.pdf"), file("c.html")]);
    expect(ready.map((one) => one.name)).toEqual(["b.pdf"]);
    expect(missed).toEqual(["a.pdf", "c.html"]);
  });
});

describe("a file they ask for", () => {
  const admin = (jobs: unknown[]) => {
    const query: Record<string, unknown> = {};
    for (const name of ["select", "eq", "is", "not", "order", "limit"]) query[name] = () => query;
    const from = (table: string) => ({ ...query, select: () => new Proxy({}, { get: (_, key) => key === "then" ? (done: (v: unknown) => unknown) => done({ data: table === "tensor_bot_jobs" ? jobs : [], error: null }) : () => from(table).select() }) });
    return { from } as never;
  };
  const jobs = [{ task_id: "t", result: "Done.", steps: [], started_at: job.started_at }];
  it("the latest work's files when none is named", async () => {
    project.files = [{ path: "audit.xlsx", at: NOW + 1 }, { path: "README.md", at: NOW + 1 }, { path: "report.docx", at: NOW + 1 }];
    expect((await findFiles(admin(jobs), { userId: "u", chatId: "c", asked: "" })).files.map((one) => one.name)).toEqual(["audit.xlsx", "report.docx"]);
  });
  it("one by part of its name; what is there when none is called that", async () => {
    project.files = [{ path: "out/Audited_workbook.xlsx", at: NOW }];
    expect((await findFiles(admin(jobs), { userId: "u", chatId: "c", asked: "audited workbook" })).files.map((one) => one.name)).toEqual(["Audited_workbook.xlsx"]);
    const none = await findFiles(admin(jobs), { userId: "u", chatId: "c", asked: "payroll" });
    expect(none).toEqual({ files: [], missed: [], others: ["Audited_workbook.xlsx"] });
  });
  it("matches names loosely, never an empty one", () => {
    expect(isCalled("Q3_Report.docx", "q3 report")).toBe(true);
    expect(isCalled("Q3_Report.docx", " ")).toBe(false);
  });
  it("a document is a PDF, or Word when asked", async () => {
    expect((await documentFile({ title: "Offer: Ada/Shop", body: "Hi" })).name).toBe("Offer Ada Shop.pdf");
    expect((await documentFile({ title: "Offer", body: "Hi" }, "docx")).name).toBe("Offer.docx");
  });
});

describe("on WhatsApp", () => {
  const row = { phone: "2348", bot_id: null, chat_id: "home", task_id: null, last_message_at: new Date().toISOString() };
  const query: Record<string, unknown> = {};
  for (const name of ["select", "eq", "order", "limit", "update", "upsert"]) query[name] = () => query;
  query.maybeSingle = async () => ({ data: row, error: null });
  query.then = (done: (value: unknown) => unknown) => done({ data: null, error: null });
  const admin = { from: () => query } as never;
  const files = [{ mediaId: "1", name: "audit.xlsx", as: "document" as const }, { mediaId: "2", name: "report.pdf", as: "document" as const }];

  it("the files follow the words", async () => {
    expect(await reachOnWhatsApp(admin, { userId: "them", chatId: "home", text: "Both are here.", why: "test", files })).toBe(true);
    expect(went).toEqual(["Both are here.", "audit.xlsx", "report.pdf"]);
  });
  it("one that did not go is owned up to", async () => {
    refuse.send = "audit.xlsx";
    await reachOnWhatsApp(admin, { userId: "them", chatId: "home", text: "Both are here.", why: "test", files });
    expect(went).toEqual(["Both are here.", "report.pdf", "audit.xlsx did not go through here. It is in the Tensor app."]);
  });
  it("is told what goes with its words, and that nothing opens beside the chat", () => {
    const look = whatsAppLook("Books", { sent: ["audit.xlsx"], missed: ["report.pdf"] });
    expect(look).toContain("Nothing opens beside the chat there");
    expect(look).toContain("right under your message: audit.xlsx");
    expect(look).toContain("Not sent, because it could not be: report.pdf");
    expect(whatsAppLook("Books", { sent: [], missed: [] })).toContain("No file goes with your message");
    expect(workPrompt("Audit it", "Books", null, "", true)).toContain("They are texting from WhatsApp");
    expect(workPrompt("Audit it", "Books")).not.toContain("WhatsApp");
  });
});
