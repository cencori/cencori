/**
 * Documents a bot writes for its person (database/brimble/7300_tensor_documents.sql): Markdown,
 * written with write_document in a conversation, opened from a card there into the panel, edited
 * by the person, and downloaded as Word, PDF or Markdown. One started from a Word file they sent
 * keeps that file (9990_tensor_documents_source.sql): its Word download is the file itself with the
 * changes written in (lib/tensor-document-word.ts).
 */
import type { WordLook } from "@/lib/tensor-document-word";
import type { WordView } from "@/lib/tensor-document-word-look";

type Admin = { from: (table: string) => any };

const TABLE = "tensor_documents";
const COLUMNS = "id, user_id, bot_id, chat_id, title, body, source, created_at, updated_at";

/** The longest a document's text may be: a long report, not a book. */
export const MAX_DOCUMENT_CHARS = 200_000;
export const MAX_TITLE_CHARS = 200;

/** The Word file a document was started from, in the tensor-files store, and how its page looks. */
export type DocumentSource = { key: string; name: string; look?: WordLook };
/** The most places one write_document may change. */
const MAX_CHANGES = 100;

export type TensorDocument = {
  id: string;
  user_id: string;
  bot_id: string | null;
  chat_id: string | null;
  title: string;
  body: string;
  source?: DocumentSource | null;
  created_at: string;
  updated_at: string;
};

export class DocumentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A title as kept: one line, trimmed, never empty. */
export function cleanTitle(value: unknown, fallback = "Untitled"): string {
  const title = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) : "";
  return title || fallback;
}

/** A document's text as kept: Markdown, within the limit. */
export function cleanBody(value: unknown): string {
  if (typeof value !== "string") throw new DocumentError("Write the document as text.");
  const body = value.replace(/\r\n?/g, "\n").trim();
  if (body.length > MAX_DOCUMENT_CHARS) throw new DocumentError(`A document can be at most ${MAX_DOCUMENT_CHARS.toLocaleString("en")} characters.`);
  return body;
}

/** The text without a first heading that only repeats its title: the title is shown above it. */
export function withoutTitle(body: string, title: string): string {
  const first = body.match(/^#\s+(.+)\n*/);
  if (!first) return body;
  const plain = (value: string) => value.replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return plain(first[1]!) === plain(title) ? body.slice(first[0].length).trimStart() : body;
}

/** A title from the document's first heading, when none was given. */
export function titleFromBody(body: string): string | null {
  const heading = body.match(/^#{1,3}\s+(.+)$/m)?.[1];
  return heading ? cleanTitle(heading.replace(/[*_`]/g, "")) : null;
}

export async function createDocument(
  admin: Admin,
  input: { userId: string; botId: string | null; chatId: string | null; title: unknown; body: unknown; source?: DocumentSource | null },
): Promise<TensorDocument> {
  const written = cleanBody(input.body);
  const title = cleanTitle(input.title, titleFromBody(written) ?? "Untitled");
  // A Word file's own title is a part of its page.
  const body = input.source ? written : withoutTitle(written, title);
  const { data, error } = await admin
    .from(TABLE)
    .insert({ user_id: input.userId, bot_id: input.botId, chat_id: input.chatId, title, body, ...(input.source ? { source: input.source } : {}) })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  return data as TensorDocument;
}

export async function readDocument(admin: Admin, userId: string, id: string): Promise<TensorDocument | null> {
  if (!UUID.test(id)) return null;
  const { data, error } = await admin.from(TABLE).select(COLUMNS).eq("id", id).eq("user_id", userId).is("archived_at", null).maybeSingle();
  if (error) throw error;
  return (data as TensorDocument | null) ?? null;
}

/** Their documents, newest first: of one conversation, or all of theirs. */
export async function listDocuments(admin: Admin, userId: string, options: { chatId?: string; limit?: number } = {}): Promise<TensorDocument[]> {
  let query = admin.from(TABLE).select(COLUMNS).eq("user_id", userId).is("archived_at", null);
  if (options.chatId) query = query.eq("chat_id", options.chatId);
  const { data, error } = await query.order("updated_at", { ascending: false }).limit(Math.min(Math.max(options.limit ?? 20, 1), 100));
  if (error) throw error;
  return (data ?? []) as TensorDocument[];
}

/** The document a bot means: by its id, or by its title among the conversation's (then theirs). */
export async function findDocument(admin: Admin, userId: string, chatId: string | null, asked: string): Promise<TensorDocument | null> {
  const wanted = asked.trim();
  if (!wanted) return null;
  if (UUID.test(wanted)) return readDocument(admin, userId, wanted);
  const named = (docs: TensorDocument[]) => docs.find((one) => one.title.toLowerCase() === wanted.toLowerCase()) ?? null;
  if (chatId) {
    const here = named(await listDocuments(admin, userId, { chatId, limit: 50 }));
    if (here) return here;
  }
  return named(await listDocuments(admin, userId, { limit: 100 }));
}

/** Keeps a change to a document: its title, its text, or both. */
export async function updateDocument(admin: Admin, userId: string, id: string, change: { title?: unknown; body?: unknown }, isFile = false): Promise<TensorDocument> {
  const patch: Record<string, string> = { updated_at: new Date().toISOString() };
  if (change.title !== undefined) patch.title = cleanTitle(change.title);
  if (change.body !== undefined) patch.body = cleanBody(change.body);
  // A bot's rewrite that starts with the title again: the title is shown above the text.
  if (patch.body && patch.title && !isFile) patch.body = withoutTitle(patch.body, patch.title);
  const { data, error } = await admin.from(TABLE).update(patch).eq("id", id).eq("user_id", userId).is("archived_at", null).select(COLUMNS).maybeSingle();
  if (error) throw error;
  if (!data) throw new DocumentError("That document does not exist.", 404);
  return data as TensorDocument;
}

/** Puts a document away; it no longer opens or shows. */
export async function archiveDocument(admin: Admin, userId: string, id: string): Promise<boolean> {
  const { data, error } = await admin.from(TABLE).update({ archived_at: new Date().toISOString() }).eq("id", id).eq("user_id", userId).is("archived_at", null).select("id");
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

export function documentJson(doc: TensorDocument, withBody = true) {
  return {
    id: doc.id,
    title: doc.title,
    ...(withBody ? { body: doc.body } : {}),
    // How the Word file it is looks, for showing its page.
    ...(withBody && doc.source?.look ? { look: doc.source.look } : {}),
    botId: doc.bot_id,
    chatId: doc.chat_id,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
  };
}

/** What a bot is told about the documents of its conversation, so it can change one by name. */
export function documentsLine(docs: TensorDocument[]): string {
  if (!docs.length) return "";
  const lines = docs.slice(0, 8).map((doc) => `- "${doc.title}" (document ${doc.id}), last changed ${doc.updated_at.slice(0, 10)}${doc.source ? `, their Word file ${doc.source.name}` : ""}`);
  return `Documents you have written in this conversation, newest first (they may have edited them since; read one with read_document before changing it):\n${lines.join("\n")}`;
}

/**
 * A document's text with some of its words changed: each change finds words that are in it once and
 * puts others in their place. So a long contract has one figure changed without being written again.
 */
export function withChanges(body: string, changes: unknown): string {
  if (!Array.isArray(changes) || !changes.length) throw new DocumentError("Say what to change: each with find (words in the document now) and put (what goes in their place).");
  if (changes.length > MAX_CHANGES) throw new DocumentError(`Change at most ${MAX_CHANGES} places at once.`);
  return changes.reduce<string>((now, given) => {
    const { find, put } = (given ?? {}) as { find?: unknown; put?: unknown };
    if (typeof find !== "string" || !find.trim() || typeof put !== "string") throw new DocumentError("Nothing was changed: each change needs find and put, both as text.");
    const at = now.indexOf(find);
    if (at < 0) throw new DocumentError(`Nothing was changed: ${JSON.stringify(find.slice(0, 200))} is not in the document as it is now. Read it with read_document and copy the words exactly, with their Markdown.`);
    if (now.indexOf(find, at + 1) >= 0) throw new DocumentError(`Nothing was changed: ${JSON.stringify(find.slice(0, 200))} is in the document more than once. Give more of the words around it.`);
    return `${now.slice(0, at)}${put}${now.slice(at + find.length)}`;
  }, body);
}

/** A Word file they sent in this conversation, opened as a document. Asked by its name, or the latest. */
export async function openWordFile(admin: Admin, chatId: string, asked: string): Promise<{ body: string; name: string; source: DocumentSource | null }> {
  const { isWord, readWord, WordError } = await import("@/lib/tensor-document-word");
  const { data, error } = await admin.from("tensor_chat_messages").select("files").eq("chat_id", chatId).eq("role", "user").not("files", "is", null).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  const files = ((data ?? []) as { files: { name: string; type: string; key: string }[] | null }[]).flatMap((row) => row.files ?? []).filter((file) => isWord(file.name, file.type));
  const wanted = asked.trim().toLowerCase();
  const file = files.find((one) => one.name.toLowerCase() === wanted) ?? files.find((one) => one.name.toLowerCase().includes(wanted));
  if (!file) throw new DocumentError(files.length ? `There is no such file here. They sent: ${[...new Set(files.map((one) => one.name))].slice(0, 10).join(", ")}.` : "They have sent no Word file (.docx or .doc) in this conversation.");
  const sent = await sourceBytes(file.key);
  if (!sent) throw new DocumentError(`${file.name} could not be opened just now. Try again.`);
  try {
    const { docxOfDoc, isOldWord } = await import("@/lib/tensor-document-doc");
    const isOld = isOldWord(sent);
    const bytes = isOld ? await docxOfDoc(sent) : sent;
    const { body, isKept, look } = await readWord(bytes);
    if (!body.trim()) throw new DocumentError(`${file.name} has no words in it to open.`);
    let key = file.key;
    if (isOld && isKept) {
      // The newer file made from it is kept beside the one they sent, and is what the changes are written into.
      key = `${file.key}.docx`;
      const { putFile } = await import("@/lib/storage/files");
      const kept = await putFile("tensor-files", key, new Uint8Array(bytes), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      if (kept.error) throw new DocumentError(`${file.name} could not be opened just now. Try again.`);
    }
    const name = file.name.replace(/\.doc$/i, ".docx");
    return { body, name, source: isKept ? { key, look, name } : null };
  } catch (problem) {
    if (problem instanceof WordError) throw new DocumentError(`${file.name}: ${problem.message}`);
    throw problem;
  }
}

async function sourceBytes(key: string): Promise<Uint8Array | null> {
  const { getFile } = await import("@/lib/storage/files");
  const kept = await getFile("tensor-files", key);
  return kept?.ok ? new Uint8Array(await kept.arrayBuffer()) : null;
}

/** What a download is made from. Without its owner, it has no pictures. */
type Written = Pick<TensorDocument, "body" | "source" | "title"> & { user_id?: string };
const imagesOf = async (doc: Written) => (doc.user_id && doc.body.includes("image:") ? (await import("@/lib/tensor-document-images")).imagesIn(doc.user_id, doc.body) : undefined);

/** A document as a Word file: the one it was started from with the changes in it, or one made for it. */
export async function documentDocx(doc: Written): Promise<Buffer> {
  const images = await imagesOf(doc);
  if (doc.source) {
    const bytes = await sourceBytes(doc.source.key);
    // Never another file in its place without a word: they would send it as theirs.
    if (!bytes) throw new DocumentError("The Word file this document was started from could not be opened just now. Try again in a moment.", 503);
    const { writeWord } = await import("@/lib/tensor-document-word");
    return writeWord(bytes, doc.body, images);
  }
  const { reportDocx } = await import("@/lib/tensor-research-export");
  return reportDocx(doc.body, doc.title, images);
}

/** A document as a PDF; one that is a Word file, looking as it does in Word. */
export async function documentPdf(doc: Written): Promise<Buffer> {
  const images = await imagesOf(doc);
  if (!doc.source) return (await import("@/lib/tensor-research-export")).reportPdf(doc.body, doc.title, images);
  const bytes = await sourceBytes(doc.source.key);
  if (!bytes) throw new DocumentError("The Word file this document was started from could not be opened just now. Try again in a moment.", 503);
  const [{ wordHtml }, { wordPdf }] = await Promise.all([import("@/lib/tensor-document-word-look"), import("@/lib/tensor-research-export")]);
  const { html, strips } = await wordHtml(bytes, doc.body, images);
  return wordPdf(html, strips, doc.source.look?.page ?? { bottom: 72, height: 841.9, left: 72, right: 72, top: 72, width: 595.3 }, doc.title);
}

/** How a document that is a Word file looks, part by part, for its page. Null for others, and when it cannot be told: the page is then drawn plainly. */
export async function documentView(doc: Pick<TensorDocument, "body" | "id" | "source">): Promise<WordView | null> {
  if (!doc.source) return null;
  try {
    const bytes = await sourceBytes(doc.source.key);
    if (!bytes) return null;
    return await (await import("@/lib/tensor-document-word-look")).wordView(bytes, doc.body, (name) => `/api/documents/${doc.id}?picture=${name}`);
  } catch (error) {
    console.error("[Tensor Documents] How a Word file looks could not be read", error instanceof Error ? error.message : error);
    return null;
  }
}

/** A document as Markdown that stands by itself: its pictures are in it. */
export async function documentMarkdown(doc: Written): Promise<string> {
  const images = await imagesOf(doc);
  if (!images) return doc.body;
  return doc.body.replace(/\]\((image:[^\s)]+)\)/g, (all, name: string) => {
    const image = images.get(name);
    return image ? `](data:${image.type};base64,${Buffer.from(image.bytes).toString("base64")})` : all;
  });
}

/** One picture put in a document (image:…), or one of the Word file it is, by its name in the text (word:1) or in a header (word:90001). */
export async function documentPicture(doc: Pick<TensorDocument, "source" | "user_id">, name: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  if (name.startsWith("image:")) return (await import("@/lib/tensor-document-images")).readImage(doc.user_id, name);
  const bytes = doc.source ? await sourceBytes(doc.source.key) : null;
  if (!bytes) return null;
  if (/^word:9\d{4}$/.test(name)) return (await import("@/lib/tensor-document-word-look")).stripPicture(bytes, name);
  return (await (await import("@/lib/tensor-document-word")).wordPictures(bytes, name)).get(name) ?? null;
}
