import { NextRequest } from "next/server";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { listening, readLiveTicket, subscribe } from "@/lib/tensor-live";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Where a browser may open the stream from: the web app, and its local copy for development. */
const ORIGINS = /^https:\/\/(www\.)?tensorade\.app$|^http:\/\/(127\.0\.0\.1|localhost):\d+$/;
/** A stream ends after this and the device opens another: no proxy holds one forever. */
const LIFETIME_MS = 15 * 60_000;
const HEARTBEAT_MS = 20_000;

function cors(request: NextRequest): Record<string, string> {
  const origin = request.headers.get("origin");
  return origin && ORIGINS.test(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
}

/**
 * A person's changes, as they happen, for each of their open devices (lib/tensor-live.ts): one
 * Server-Sent Events stream, each event the id of a conversation that changed, for the device to
 * read again. The web opens it with a ticket (?ticket=, from ./ticket); the phone and the desktop
 * send their session as they do everywhere else.
 */
export async function GET(request: NextRequest) {
  const ticket = request.nextUrl.searchParams.get("ticket");
  let userId = ticket ? readLiveTicket(ticket) : null;
  if (!userId && !ticket) userId = (await authenticateTensorDataRequest(request.headers.get("authorization")))?.user.id ?? null;
  if (!userId) return new Response("Not signed in.", { status: 401, headers: { ...cors(request), "Cache-Control": "no-store" } });
  const person = userId;

  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const write = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      // How long to wait before opening another when this one ends (EventSource reads it).
      write(`retry: 2000\n`);
      write(`event: ready\ndata: ${JSON.stringify({ listening: listening() })}\n\n`);
      const unsubscribe = subscribe(person, (event) => write(`data: ${JSON.stringify(event)}\n\n`));
      const beat = setInterval(() => write(`: beat\n\n`), HEARTBEAT_MS);
      const end = setTimeout(() => stop(), LIFETIME_MS);
      stop = () => {
        if (!open) return;
        open = false;
        unsubscribe();
        clearInterval(beat);
        clearTimeout(end);
        try {
          controller.close();
        } catch {
          // Already closed by the other side.
        }
      };
      request.signal.addEventListener("abort", () => stop());
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      ...cors(request),
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      // Proxies in front pass each event on as it comes instead of holding them.
      "X-Accel-Buffering": "no",
    },
  });
}
