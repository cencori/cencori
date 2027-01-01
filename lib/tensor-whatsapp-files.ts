import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { WhatsAppChannel } from "@/lib/channels/whatsapp";
import type { BotJob } from "@/lib/tensor-bot-jobs";
import type { WorkStep } from "@/lib/tensor-work-steps";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Files Tensor made, sent on its WhatsApp number as files. In the apps a document, a spreadsheet or
 * a project's file opens beside the chat; on WhatsApp nothing does, so the file itself goes there.
 * Each is given to WhatsApp before Tensor says anything of it, so what it says is what happens:
 * one WhatsApp did not take is known to be missing when the words are written.
 */

/** The most files sent with one message. */
export const FILES_MOST = 5;
const FILE_MAX_BYTES = 20 * 1024 * 1024;
const PICTURE_MAX_BYTES = 5 * 1024 * 1024;

const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** The kinds WhatsApp takes, by ending. CSV is not one of its own: it goes as the plain text it is. */
const KINDS: Record<string, { type: string; as: "document" | "image" }> = {
  pdf: { type: "application/pdf", as: "document" },
  docx: { type: WORD, as: "document" },
  doc: { type: "application/msword", as: "document" },
  xlsx: { type: EXCEL, as: "document" },
  xls: { type: "application/vnd.ms-excel", as: "document" },
  pptx: { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", as: "document" },
  ppt: { type: "application/vnd.ms-powerpoint", as: "document" },
  csv: { type: "text/plain", as: "document" },
  txt: { type: "text/plain", as: "document" },
  png: { type: "image/png", as: "image" },
  jpg: { type: "image/jpeg", as: "image" },
  jpeg: { type: "image/jpeg", as: "image" },
};
/** What work leaves for someone to keep, told from the code and notes it leaves for itself. */
const FINISHED = "pdf|docx|doc|xlsx|xls|pptx|ppt|csv";

const endingOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
const nameOf = (path: string) => path.split("/").pop() ?? path;

export type MadeFile = { name: string; bytes: Uint8Array };
/** One WhatsApp has, ready to go in a message. */
export type ReadyFile = { mediaId: string; name: string; as: "document" | "image" };
export type Readied = { ready: ReadyFile[]; missed: string[] };

/** Tensor's number, to send from; null when it is not set up here. */
async function sharedChannel(admin: Admin): Promise<{ channel: WhatsAppChannel; token: string } | null> {
  const token = process.env.META_SYSTEM_USER_TOKEN;
  if (!token) return null;
  const { liveSharedNumber } = await import("@/lib/tensor-shared-whatsapp");
  const live = await liveSharedNumber(admin);
  if (!live) return null;
  const channel = { id: "tensor-shared-whatsapp", projectId: "", status: "active", accessTokenEncrypted: null, metadata: { kind: "whatsapp_channel", phone_number_id: live.phoneNumberId, enabled: true } } as unknown as WhatsAppChannel;
  return { channel, token };
}

/** Gives files to WhatsApp, to be sent once the words are. What it does not take is named, never thrown. */
export async function readyFiles(admin: Admin, files: MadeFile[]): Promise<Readied> {
  const taken = files.slice(0, FILES_MOST);
  const missed = files.slice(FILES_MOST).map((file) => file.name);
  if (!taken.length) return { ready: [], missed };
  const from = await sharedChannel(admin).catch(() => null);
  if (!from) return { ready: [], missed: files.map((file) => file.name) };
  const { uploadMedia } = await import("@/lib/channels/whatsapp");
  const given = await Promise.all(
    taken.map(async (file): Promise<ReadyFile | null> => {
      const kind = KINDS[endingOf(file.name)];
      if (!kind || !file.bytes.byteLength || file.bytes.byteLength > (kind.as === "image" ? PICTURE_MAX_BYTES : FILE_MAX_BYTES)) return null;
      try {
        return { mediaId: await uploadMedia(from.channel, from.token, { name: file.name, mimeType: kind.type, bytes: file.bytes }), name: file.name, as: kind.as };
      } catch (error) {
        console.error("[Tensor WhatsApp] A file was not taken", error instanceof Error ? error.message : error);
        return null;
      }
    }),
  );
  given.forEach((one, at) => !one && missed.push(taken[at]!.name));
  return { ready: given.flatMap((one) => (one ? [one] : [])), missed };
}

/** Sends files WhatsApp has, in order; the names of those that did not go. */
export async function sendReady(channel: WhatsAppChannel, token: string, to: string, files: ReadyFile[], onSent?: (id: string, body: string) => unknown): Promise<string[]> {
  if (!files.length) return [];
  const { sendMedia } = await import("@/lib/channels/whatsapp");
  const failed: string[] = [];
  for (const file of files) {
    try {
      const id = await sendMedia(channel, token, to, { id: file.mediaId, as: file.as, name: file.name });
      if (id) await onSent?.(id, `[File: ${file.name}]`);
    } catch (error) {
      console.error("[Tensor WhatsApp] A file was not sent", error instanceof Error ? error.message : error);
      failed.push(file.name);
    }
  }
  return failed;
}

/** Said when WhatsApp took a file and then would not deliver it, after the words said it was coming. */
export const notSent = (names: string[]) => `${names.join(", ")} did not go through here. ${names.length === 1 ? "It is" : "They are"} in the Tensor app.`;

/* ---------------------------------------------------------------------------
   Documents and spreadsheets of a conversation
   --------------------------------------------------------------------------- */

const documentName = (title: string, ending: string) => `${title.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Document"}.${ending}`;

/** A document as a file: PDF, which every phone opens, or Word when they want to edit it. One that is their own Word file goes back as one. */
export async function documentFile(doc: Pick<import("@/lib/tensor-documents").TensorDocument, "body" | "source" | "title"> & { user_id?: string }, asked?: "pdf" | "docx"): Promise<MadeFile> {
  const format = asked ?? (doc.source ? "docx" : "pdf");
  if (format === "docx") return { bytes: await (await import("@/lib/tensor-documents")).documentDocx(doc), name: documentName(doc.title, format) };
  return { bytes: await (await import("@/lib/tensor-documents")).documentPdf(doc), name: documentName(doc.title, format) };
}

/** A spreadsheet as its Excel file. */
export async function sheetFile(admin: Admin, sheet: import("@/lib/tensor-sheets").TensorSpreadsheet): Promise<MadeFile> {
  const { openSpreadsheetFile } = await import("@/lib/tensor-sheet-file");
  const { bytes, extension } = await openSpreadsheetFile(admin, sheet);
  // WhatsApp takes no Excel file with macros under its own ending.
  if (extension === "xlsm") throw new Error("WhatsApp takes no Excel file with macros.");
  return { name: documentName(sheet.title, extension), bytes };
}

/* ---------------------------------------------------------------------------
   Files of work done in a project
   --------------------------------------------------------------------------- */

/** The files work opened for them, from its steps. */
export const shownIn = (steps: WorkStep[] | null | undefined): string[] => [...new Set((steps ?? []).flatMap((step) => (step.type === "commandExecution" && step.shows ? [step.shows] : [])))];

/** The finished files an answer names ("audit.xlsx", "reports/June 2026.pdf" in code marks). */
export function namedIn(answer: string): string[] {
  const marked = [...answer.matchAll(new RegExp(`[\`"“(\\[]([^\`"”()\\[\\]\\n]{1,160}\\.(?:${FINISHED}))[\`"”)\\]]`, "gi"))].map((found) => found[1]!);
  const plain = [...answer.matchAll(new RegExp(`(?<![\\w/.-])((?:[\\w.-]+/)*[\\w.-]+\\.(?:${FINISHED}))(?![\\w/])`, "gi"))].map((found) => found[1]!);
  const names = [...new Set([...marked, ...plain].filter((one) => !/^https?:/i.test(one) && !one.includes("://")).map((one) => one.trim().replace(/^\/data\/repo\//, "").replace(/^\.\//, "")))];
  // "2026.pdf", the end of a marked "June 2026.pdf", is not another file.
  return names.filter((one) => !names.some((other) => other !== one && other.endsWith(` ${one}`)));
}

/** Folders of what builds make and people send, never what the work made for them. */
const PASSED_OVER = ["node_modules", ".git", ".next", "dist", "build", ".cache", ".venv", "venv", "uploads"];
const NOTES = /^(?:readme|agents|claude|changelog|license|contributing|todo)\b/i;

/**
 * Which of a project's files are the ones to send, from those there (newest first): what the work
 * opened for them, and what its answer names; when it did neither, what it made since it began.
 */
export function chosen(there: Array<{ path: string; at: number }>, work: { shown: string[]; named: string[]; since: number }): string[] {
  const paths = there.map((one) => one.path);
  const found = (asked: string) => (paths.includes(asked) ? asked : paths.find((path) => nameOf(path).toLowerCase() === nameOf(asked).toLowerCase()));
  const wanted = [...work.shown, ...work.named].flatMap((one) => found(one) ?? []);
  if (wanted.length) return [...new Set(wanted)];
  const finished = new RegExp(`\\.(?:${FINISHED})$`, "i");
  return there.filter((one) => one.at >= work.since && finished.test(one.path)).map((one) => one.path);
}

type There = { path: string; at: number; size: number };

/** The files in a project that could be sent, newest first. */
async function filesThere(client: import("@/lib/tensor-runtime-client").RuntimeClient): Promise<There[]> {
  const endings = [...Object.keys(KINDS), "md"];
  const command = [
    "find", ".", "(", ...PASSED_OVER.flatMap((name, at) => [...(at ? ["-o"] : []), "-name", name]), ")", "-prune", "-o",
    "-type", "f", "(", ...endings.flatMap((ending, at) => [...(at ? ["-o"] : []), "-iname", `*.${ending}`]), ")", "-printf", "%T@\t%s\t%P\n",
  ];
  const { run } = await import("@/lib/tensor-bot-computer");
  const listed = await run(client, command, 30_000);
  return listed.stdout
    .split("\n")
    .flatMap((line) => {
      const [at, size, path] = line.split("\t");
      return path ? [{ path, at: Number(at) * 1000, size: Number(size) }] : [];
    })
    .sort((a, b) => b.at - a.at);
}

/** A file read from a project; its words made a PDF when they are Markdown, which no phone opens. */
async function readThere(client: import("@/lib/tensor-runtime-client").RuntimeClient, file: There): Promise<MadeFile | null> {
  if (file.size > FILE_MAX_BYTES) return null;
  const { WORKSPACE } = await import("@/lib/tensor-bot-computer");
  const { dataBase64 } = await client.request<{ dataBase64: string }>("fs/readFile", { path: `${WORKSPACE}/${file.path}` }, 60_000);
  const bytes = Buffer.from(dataBase64, "base64");
  const name = nameOf(file.path);
  if (endingOf(name) !== "md") return { name, bytes };
  const title = name.replace(/\.md$/i, "").replace(/[-_]+/g, " ");
  return documentFile({ title, body: bytes.toString("utf8") });
}

/** Files got for sending, and the names of those there that could not be. */
type Got = { files: MadeFile[]; missed: string[] };

async function read(client: import("@/lib/tensor-runtime-client").RuntimeClient, files: There[]): Promise<Got> {
  const got: Got = { files: [], missed: [] };
  for (const file of files.slice(0, FILES_MOST)) {
    const made = await readThere(client, file).catch((error: unknown) => {
      console.error("[Tensor WhatsApp] A project's file could not be read", error instanceof Error ? error.message : error);
      return null;
    });
    if (made) got.files.push(made);
    else got.missed.push(nameOf(file.path));
  }
  got.missed.push(...files.slice(FILES_MOST).map((file) => nameOf(file.path)));
  return got;
}

/** What work in a project made for them, given to WhatsApp. Never throws: nothing to send is an answer too. */
export async function readyFromWork(admin: Admin, job: Pick<BotJob, "user_id" | "started_at">, taskId: string, answer: string, shown: string[]): Promise<Readied> {
  try {
    const { onComputer } = await import("@/lib/tensor-bot-computer");
    const got = await onComputer(admin, job.user_id, taskId, async (client) => {
      const there = await filesThere(client);
      const paths = chosen(there, { shown, named: namedIn(answer), since: Date.parse(job.started_at) });
      return read(client, paths.map((path) => there.find((one) => one.path === path)!));
    });
    const readied = await readyFiles(admin, got.files);
    return { ready: readied.ready, missed: [...got.missed, ...readied.missed] };
  } catch (error) {
    console.error("[Tensor WhatsApp] What work made could not be fetched", error instanceof Error ? error.message : error);
    return { ready: [], missed: shown.map(nameOf) };
  }
}

/* ---------------------------------------------------------------------------
   One they ask for (send_file)
   --------------------------------------------------------------------------- */

/** How many of the conversation's latest pieces of work are looked through. */
const WORK_LOOKED_AT = 3;

/** Whether a file's name is the one asked for: said whole, without its ending, or in part. */
export const isCalled = (name: string, asked: string): boolean => {
  const plain = (value: string) => value.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const [has, wants] = [plain(name), plain(asked)];
  return Boolean(wants) && (has === wants || has.includes(wants));
};

/**
 * A file they ask for: a document or spreadsheet of this conversation by its title, or a file its
 * work left in a project by its name; with nothing asked for, what the latest work made.
 */
export async function findFiles(admin: Admin, input: { userId: string; chatId: string; asked: string; format?: string }): Promise<Got & { others: string[] }> {
  const asked = input.asked.trim();
  if (asked) {
    const { findDocument } = await import("@/lib/tensor-documents");
    const doc = await findDocument(admin, input.userId, input.chatId, asked);
    if (doc) return { files: [await documentFile(doc, input.format === "docx" || input.format === "pdf" ? input.format : undefined)], missed: [], others: [] };
    const { findSpreadsheet } = await import("@/lib/tensor-sheets");
    const sheet = await findSpreadsheet(admin, input.userId, input.chatId, asked);
    if (sheet) return { files: [await sheetFile(admin, sheet)], missed: [], others: [] };
  }
  const { data, error } = await admin
    .from("tensor_bot_jobs")
    .select("task_id, result, steps, started_at, mac_id")
    .eq("user_id", input.userId)
    .eq("plain_chat_id", input.chatId)
    .eq("status", "done")
    .is("mac_id", null)
    .not("task_id", "is", null)
    .order("started_at", { ascending: false })
    .limit(10);
  if (error) throw error;
  const jobs = (data ?? []) as Array<{ task_id: string; result: string | null; steps: WorkStep[] | null; started_at: string }>;
  const latest = jobs.filter((job, at) => jobs.findIndex((one) => one.task_id === job.task_id) === at).slice(0, WORK_LOOKED_AT);
  const others: string[] = [];
  const { onComputer } = await import("@/lib/tensor-bot-computer");
  for (const job of latest) {
    const got = await onComputer(admin, input.userId, job.task_id, async (client) => {
      const there = (await filesThere(client)).filter((one) => !NOTES.test(nameOf(one.path)));
      const since = Date.parse(job.started_at);
      let picked: There[];
      if (asked) {
        const exact = there.filter((one) => one.path === asked || nameOf(one.path).toLowerCase() === nameOf(asked).toLowerCase());
        picked = exact.length ? exact.slice(0, 1) : there.filter((one) => isCalled(nameOf(one.path), asked)).slice(0, 1);
      } else {
        const paths = chosen(there, { shown: shownIn(job.steps), named: namedIn(job.result ?? ""), since });
        picked = paths.map((path) => there.find((one) => one.path === path)!);
      }
      others.push(...there.filter((one) => !picked.includes(one)).slice(0, 12).map((one) => nameOf(one.path)));
      return read(client, picked);
    }).catch((failure: unknown) => {
      console.error("[Tensor WhatsApp] A project's files could not be looked at", failure instanceof Error ? failure.message : failure);
      return null;
    });
    if (got && (got.files.length || got.missed.length)) return { ...got, others };
  }
  return { files: [], missed: [], others };
}
