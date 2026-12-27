import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { isUuid } from "@/lib/tensor-chats";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { markPlayed, voiceNoteAudio } from "@/lib/tensor-voice-notes";

type Context = { params: Promise<{ noteId: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** A voice note Tensor sent them: its audio, only for the person it was sent to. */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { noteId } = await context.params;
  if (!isUuid(noteId)) return json({ error: "That voice note does not exist." }, 404);
  try {
    const audio = await voiceNoteAudio(session.admin, session.user.id, noteId);
    if (!audio?.body) return json({ error: "That voice note does not exist." }, 404);
    const length = audio.headers.get("content-length");
    return new NextResponse(audio.body, {
      // It never changes: the browser that played it once may keep it, no one between.
      headers: { "content-type": "audio/mpeg", ...(length ? { "content-length": length } : {}), "cache-control": "private, max-age=604800, immutable" },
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
