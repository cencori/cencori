/**
 * Documents a bot writes for its person (database/brimble/7300_tensor_documents.sql): Markdown,
 * written with write_document in a conversation, opened from a card there into the panel, edited
 * by the person, and downloaded as Word, PDF or Markdown.
 */

type Admin = { from: (table: string) => any };

const TABLE = "tensor_documents";
const COLUMNS = "id, user_id, bot_id, chat_id, title, body, created_at, updated_at";

/** The longest a document's text may be: a long report, not a book. */
export const MAX_DOCUMENT_CHARS = 200_000;
export const MAX_TITLE_CHARS = 200;

export type TensorDocument = {
  id: string;
  user_id: string;
  bot_id: string | null;
  chat_id: string | null;
  title: string;
  body: string;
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
  input: { userId: string; botId: string | null; chatId: string | null; title: unknown; body: unknown },
): Promise<TensorDocument> {
  const written = cleanBody(input.body);
  const title = cleanTitle(input.title, titleFromBody(written) ?? "Untitled");
  const body = withoutTitle(written, title);
  const { data, error } = await admin
    .from(TABLE)
    .insert({ user_id: input.userId, bot_id: input.botId, chat_id: input.chatId, title, body })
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
export async function updateDocument(admin: Admin, userId: string, id: string, change: { title?: unknown; body?: unknown }): Promise<TensorDocument> {
  const patch: Record<string, string> = { updated_at: new Date().toISOString() };
  if (change.title !== undefined) patch.title = cleanTitle(change.title);
  if (change.body !== undefined) patch.body = cleanBody(change.body);
  // A bot's rewrite that starts with the title again: the title is shown above the text.
  if (patch.body && patch.title) patch.body = withoutTitle(patch.body, patch.title);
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
    botId: doc.bot_id,
    chatId: doc.chat_id,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
  };
}

/** What a bot is told about the documents of its conversation, so it can change one by name. */
export function documentsLine(docs: TensorDocument[]): string {
  if (!docs.length) return "";
  const lines = docs.slice(0, 8).map((doc) => `- "${doc.title}" (document ${doc.id}), last changed ${doc.updated_at.slice(0, 10)}`);
  return `Documents you have written in this conversation, newest first (they may have edited them since; read one with read_document before changing it):\n${lines.join("\n")}`;
}
