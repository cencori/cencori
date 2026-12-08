import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * The owner of a business Tensor runs, texting Tensor on WhatsApp. Linking is Studio's (Tensor
 * texts the owner a code from the business's number, lib/studio/owner-whatsapp.ts); what answers
 * is Tensor: the owner's message becomes a turn in the chat the business was set up in, so it is
 * the same Tensor with the same memory and tools as in the app, and the conversation is there to
 * read in the app too. Its answer goes back on WhatsApp.
 */

export type OwnerBusiness = { taskId: string; userId: string; chatId: string; name: string };

/** The Tensor project a Studio business is, with the chat Tensor talks to its owner in. */
export async function tensorBusinessOf(admin: Admin, projectId: string): Promise<OwnerBusiness | null> {
  const { data: link } = await admin
    .from("tensor_project_businesses")
    .select("task_id, user_id, home_chat_id, organizations(name)")
    .eq("project_id", projectId)
    .maybeSingle();
  if (!link) return null;
  let chatId = (link.home_chat_id as string | null) ?? null;
  if (!chatId) {
    const { data: chat } = await admin
      .from("tensor_cloud_chats")
      .select("id")
      .eq("task_id", link.task_id)
      .not("thread_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    chatId = (chat as { id: string } | null)?.id ?? null;
  }
  if (!chatId) return null;
  const org = link.organizations as unknown as { name: string } | { name: string }[] | null;
  return { taskId: link.task_id as string, userId: link.user_id as string, chatId, name: (Array.isArray(org) ? org[0]?.name : org?.name) ?? "the business" };
}

/** Pictures Tensor made (lib/tensor-image-make.ts) named in its answer: sent as pictures, taken out of the words. */
const MADE_PICTURE = /https?:\/\/[^\s)\]]+\/api\/files\/tensor-images\/[^\s)\]]+/g;

/** Where Cencori's own files are served: only pictures there are sent as pictures. */
function filesOrigin(): string {
  try {
    return new URL(process.env.FILES_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || "https://cencori.com").origin;
  } catch {
    return "https://cencori.com";
  }
}

export function picturesIn(answer: string, origin = filesOrigin()): { text: string; pictures: string[] } {
  const pictures = [...new Set(answer.match(MADE_PICTURE) ?? [])].filter((link) => {
    try {
      return new URL(link).origin === origin;
    } catch {
      return false;
    }
  });
  const text = answer
    .replace(/!?\[[^\]]*\]\((https?:\/\/[^)\s]+\/api\/files\/tensor-images\/[^)\s]+)\)/g, "")
    .replace(MADE_PICTURE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, pictures };
}

/** Markdown as WhatsApp shows it: *bold*, headings as bold lines, links as text with the address. */
export function toWhatsApp(markdown: string): string {
  return markdown
    .replace(/```[a-z]*\n?/gi, "```")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
    .replace(/__([^_\n]+)__/g, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label: string, url: string) => (label === url ? url : `${label} (${url})`))
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What the owner's WhatsApp message is sent to Tensor as: a note it answers in the business's chat. */
export function ownerPrompt(input: { business: string; text: string; justLinked: boolean; name: string | null }): string {
  if (input.justLinked) {
    return `[Tensor: WhatsApp linked: ${input.name ?? "the owner"} just linked their WhatsApp, so from now on they can text you there about ${input.business}, and what needs them comes there too. Greet them in one or two short sentences${input.name ? `, by name` : ""}, in the first person, and say they can ask you anything about the business there. Your answer is sent to them on WhatsApp: short and plain.]`;
  }
  return [
    `[Tensor: WhatsApp from the owner of ${input.business}${input.name ? ` (${input.name})` : ""}. Answer as you would here, in the first person, with the business tool and anything else you need. Your answer is sent to them on WhatsApp: short, plain, no tables, at most a few short lines unless they asked for more. If something needs their yes before you do it, ask, and do it when they reply yes. To send them a picture you made with make_image, put its address in your answer: it reaches them as the picture itself.]`,
    "",
    input.text,
  ].join("\n");
}

/** Tensor's answer to the owner's WhatsApp message, as WhatsApp text, or null when it could not answer. */
export type OwnerFile = { bytes: ArrayBuffer; mimeType: string; kind: "image" | "document"; caption: string | null; filename: string | null; index: number };

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

/** Where an owner's file goes in the project: uploads/whatsapp, named by when it came and what it is. */
export function uploadPath(file: Pick<OwnerFile, "mimeType" | "kind" | "filename" | "index">, at = new Date()): string {
  const stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  // The name they gave, kept readable but only ever letters, digits, dashes and underscores: no dots
  // or slashes, so it can never name anything outside uploads/whatsapp.
  const original = file.filename ?? "";
  const dot = original.lastIndexOf(".");
  const givenExtension = dot > 0 ? original.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) : "";
  const stem = (dot > 0 ? original.slice(0, dot) : original).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  const extension = EXTENSIONS[file.mimeType] ?? (givenExtension || (file.kind === "image" ? "jpg" : "bin"));
  const base = stem || (file.kind === "image" ? "picture" : "document");
  return `/data/repo/uploads/whatsapp/${stamp}-${file.index + 1}-${base}.${extension}`;
}

export async function answerOwnerThroughTensor(
  admin: Admin,
  business: OwnerBusiness,
  input: { text: string; justLinked: boolean; name: string | null; files?: OwnerFile[] },
): Promise<string | null> {
  // On the bots layout, the business is a bot: a message with no files is the owner's in the bot's
  // one conversation, the one the apps show (lib/tensor-bot-channels.ts). Files still go to the
  // project, where they are saved.
  if (!input.files?.length && input.text.trim()) {
    const channels = await import("@/lib/tensor-bot-channels");
    const bot = await channels.botOfBusiness(admin, business.userId, business.taskId).catch(() => null);
    if (bot) {
      const answered = await channels.answerOnChannel(admin, bot, input.text).catch((failure) => {
        console.warn("[Tensor Business] Answering the owner in the bot's conversation failed", failure);
        return null;
      });
      if (answered) {
        const { text, pictures } = picturesIn(answered);
        return [toWhatsApp(text).slice(0, 3500), ...pictures].filter(Boolean).join("\n");
      }
    }
  }
  const { runInProjectChat } = await import("@/lib/tensor-schedules");
  const now = new Date();
  const files = (input.files ?? []).map((file) => ({ ...file, path: uploadPath(file, now) }));
  const sent = files.length
    ? `${input.text ? `${input.text}\n\n` : ""}[They sent ${files.length === 1 ? "a file" : `${files.length} files`}, now in this project: ${files
        .map((file) => `${file.path.replace("/data/repo/", "")}${file.caption ? ` (caption: "${file.caption}")` : ""}`)
        .join("; ")}. Use them for what they ask; when they only sent them, say in your own words what you can do with them.]`
    : input.text;
  const result = await runInProjectChat(admin, {
    userId: business.userId,
    taskId: business.taskId,
    cloudChatId: business.chatId,
    prompt: ownerPrompt({ business: business.name, text: sent, justLinked: input.justLinked, name: input.name }),
    files: files.map((file) => ({ path: file.path, bytes: file.bytes })),
    // Busy in the app: a WhatsApp message waits a little, then says so.
    busyWaitMs: 3 * 60_000,
  });
  if (!result.ok) {
    console.warn("[Tensor Business] Answering the owner on WhatsApp failed", { task: business.taskId, error: result.error });
    return null;
  }
  // Pictures come out before the words are formatted (a Markdown image would not survive it) or cut,
  // and go back on lines of their own for the sender to send as pictures.
  const { text, pictures } = picturesIn(result.message.content);
  return [toWhatsApp(text).slice(0, 3500), ...pictures].filter(Boolean).join("\n");
}
