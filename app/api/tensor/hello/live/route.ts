import { streamHello } from "@/lib/tensor-hello";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

// Tensor's answer to "What can you do?", written as the visitor watches: one JSON event to a line
// (HelloEvent, lib/tensor-hello.ts). Open to anyone and takes nothing from them.
export async function GET(request: Request) {
  const stop = new AbortController();
  request.signal.addEventListener("abort", () => stop.abort());
  const events = streamHello(stop.signal);
  const first = await events.next();
  if (first.done) return Response.json({ error: "Tensor could not answer just now." }, { status: 503, headers: { "Cache-Control": "no-store" } });

  const encoder = new TextEncoder();
  const line = (event: unknown) => encoder.encode(`${JSON.stringify(event)}\n`);
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(line(first.value)),
    async pull(controller) {
      const next = await events.next().catch(() => null);
      if (!next || next.done) controller.close();
      else controller.enqueue(line(next.value));
    },
    cancel: () => stop.abort(),
  });
  return new Response(body, {
    headers: { "Cache-Control": "no-store, no-transform", "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" },
  });
}
