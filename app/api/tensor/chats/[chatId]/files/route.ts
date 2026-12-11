import { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { CHAT_FILE_MAX_BYTES, keepChatFile } from "@/lib/tensor-chat-files";
import { readPlainChat } from "@/lib/tensor-chats";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { readTicket } from "@/lib/tensor-live";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Where a browser may send a file from: the web app, and its local copy for development. */
const ORIGINS = /^https:\/\/(www\.)?tensorade\.app$|^http:\/\/(127\.0\.0\.1|localhost):\d+$/;

function cors(request: NextRequest): Record<string, string> {
  const origin = request.headers.get("origin");
  return origin && ORIGINS.test(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "content-type, x-file-name, authorization", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Max-Age": "600", Vary: "Origin" }
    : {};
}

export function OPTIONS(request: NextRequest) {
  return new Response(null, { status: 204, headers: cors(request) });
}

/**
 * One file for a bot's conversation (lib/tensor-chat-files.ts): its bytes as the body, its name in
 * x-file-name (URI-encoded), its type as the content type. Kept, its words read, and its key
 * returned for the message that carries it. The web sends it with a ticket (?ticket=, from
 * /api/tensor/upload-ticket): its host caps what passes through it, so the file comes straight
 * here. The phone and the desktop send their session.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ chatId: string }> }) {
  const headers = { ...cors(request), "Cache-Control": "no-store" };
  const answer = (body: unknown, status = 200) => Response.json(body, { status, headers });
  const ticket = request.nextUrl.searchParams.get("ticket");
  const userId = ticket ? readTicket(ticket, "tensor-upload-ticket") : ((await authenticateTensorDataRequest(request.headers.get("authorization")))?.user.id ?? null);
  if (!userId) return answer({ error: "Your Cencori session is invalid." }, 401);

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > CHAT_FILE_MAX_BYTES) return answer({ error: "That file is larger than 10 MB." }, 413);
  const chat = await readPlainChat(createAdminClient(), userId, (await context.params).chatId).catch(() => null);
  if (!chat) return answer({ error: "That chat does not exist." }, 404);

  let name = "file";
  try {
    name = decodeURIComponent(request.headers.get("x-file-name") ?? "file");
  } catch {
    // A name that does not decode is kept as "file".
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) return answer({ error: "That file is empty." }, 400);
  if (bytes.byteLength > CHAT_FILE_MAX_BYTES) return answer({ error: "That file is larger than 10 MB." }, 413);
  const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase().slice(0, 120);
  try {
    const kept = await keepChatFile(chat.id, { name, type, bytes });
    return answer({ file: { key: kept.key, name: kept.name, type: kept.type, size: kept.size, url: kept.url } });
  } catch (error) {
    console.error("[Tensor Chats] Keeping a file failed", error instanceof Error ? error.message : error);
    return answer({ error: "That file could not be saved. Try again." }, 502);
  }
}
