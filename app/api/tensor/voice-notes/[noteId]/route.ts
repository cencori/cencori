import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { isUuid } from "@/lib/tensor-chats";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { isWav, SAID_MAX_BYTES, saidAudio, storeSaid } from "@/lib/tensor-said-notes";
import { markPlayed, voiceNoteAudio } from "@/lib/tensor-voice-notes";

type Context = { params: Promise<{ noteId: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** A voice note in their conversation, Tensor's or their own: its audio, only for them. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { noteId } = await context.params;
  if (!isUuid(noteId)) return json({ error: "That voice note does not exist." }, 404);
  try {
    const fromTensor = await voiceNoteAudio(session.admin, session.user.id, noteId);
    const audio = fromTensor ?? (await saidAudio(session.admin, session.user.id, noteId));
    if (!audio?.body) return json({ error: "That voice note does not exist." }, 404);
    const length = audio.headers.get("content-length");
    return new NextResponse(audio.body, {
      // It never changes: the browser that played it once may keep it, no one between.
      headers: { "content-type": fromTensor ? "audio/mpeg" : "audio/wav", ...(length ? { "content-length": length } : {}), "cache-control": "private, max-age=604800, immutable" },
    });
  } catch (error) {
    console.error("[Tensor Voice Note] Reading one failed", error);
    return json({ error: "That voice note could not be played just now." }, 503);
  }
}

/** They played it (or read its words). */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { noteId } = await context.params;
  if (!isUuid(noteId)) return json({ error: "That voice note does not exist." }, 404);
  try {
    await markPlayed(session.admin, session.user.id, noteId);
    return json({ played: true });
  } catch (error) {
    console.error("[Tensor Voice Note] Marking one played failed", error);
    return json({ error: "That could not be kept just now." }, 503);
  }
}

/** The audio of a voice note they sent, following its message: a WAV recording as the body. */
export async function PUT(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { noteId } = await context.params;
  if (!isUuid(noteId)) return json({ error: "That voice note does not exist." }, 404);
  if (Number(request.headers.get("content-length") ?? 0) > SAID_MAX_BYTES) return json({ error: "That recording is too long." }, 413);
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > SAID_MAX_BYTES) return json({ error: "That recording is too long." }, 413);
    if (!isWav(bytes)) return json({ error: "That is not a recording." }, 415);
    const kept = await storeSaid(session.admin, session.user.id, noteId.toLowerCase(), bytes);
    return kept === "stored" ? json({ stored: true }) : json({ error: "That voice note does not exist." }, 404);
  } catch (error) {
    console.error("[Tensor Said Note] Keeping audio failed", error);
    return json({ error: "That recording could not be kept just now." }, 503);
  }
}
