/**
 * Reading a plain chat's streamed answer: its words, and the web searches it asks for
 * (app/api/tensor/chats/[chatId]/messages). Kept here so it can be tested; a route file may only
 * export its handlers.
 */

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
/** What a message says: words, or words and images (a pasted or dropped picture, as a data URL). */
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** The streamed answer, piece by piece: its words as they come, then any searches it asks for. */
/** What a stream carried, for diagnosing calls that never arrive. */
export type StreamSeen = { chunks: number; toolPieces: number; finish: string | null; model: string | null };

export async function* readStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  seen?: StreamSeen,
): AsyncGenerator<{ kind: "text"; text: string } | { kind: "thought"; text: string } | { kind: "call"; call: ToolCall } | { kind: "cut" }> {
  const reader = body.getReader();
  // Stopping cancels the stream itself, so the model stops generating, not only the reading.
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop);
  const decoder = new TextDecoder();
  let buffer = "";
  // Tool calls may arrive whole or in pieces; either way they are put together by their index.
  const calls = new Map<number, ToolCall>();
  /** The model stopped at its length limit, mid-answer, rather than finishing. */
  let cut = false;
  let ended = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (signal.aborted) throw new Error("stopped");
      if (done) {
        ended = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n");
      while (end !== -1) {
        const raw = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf("\n");
        if (!raw.startsWith("data:")) continue;
        const data = raw.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let parsed: {
          choices?: {
            finish_reason?: string | null;
            delta?: {
              content?: unknown;
              /** What the model is thinking before it speaks (lib/gateway/engine.ts, for Tensor's chats). */
              reasoning_content?: unknown;
              tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
            };
          }[];
          model?: string;
          // The gateway's chat stream says what failed as a string; others as { message }.
          error?: string | { message?: unknown };
        };
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        if (parsed.error) {
          const why = typeof parsed.error === "string" ? parsed.error : parsed.error.message;
          throw new Error(typeof why === "string" && why ? why : "upstream_error");
        }
        if (seen) {
          seen.chunks += 1;
          if (parsed.model) seen.model = parsed.model;
          const finish = parsed.choices?.[0]?.finish_reason;
          if (finish) seen.finish = finish;
          seen.toolPieces += parsed.choices?.[0]?.delta?.tool_calls?.length ?? 0;
        }
        if (parsed.choices?.[0]?.finish_reason === "length") cut = true;
        const delta = parsed.choices?.[0]?.delta;
        if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) yield { kind: "thought", text: delta.reasoning_content };
        if (typeof delta?.content === "string" && delta.content) yield { kind: "text", text: delta.content };
        for (const piece of delta?.tool_calls ?? []) {
          const index = piece.index ?? calls.size;
          const call = calls.get(index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
          if (piece.id) call.id = piece.id;
          if (piece.function?.name) call.function.name += piece.function.name;
          if (piece.function?.arguments) call.function.arguments += piece.function.arguments;
          calls.set(index, call);
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    // Left before its end (they wrote, and it stops to read it): the model stops generating too.
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  for (const [index, call] of [...calls.entries()].sort(([a], [b]) => a - b)) {
    yield { kind: "call", call: { ...call, id: call.id || `call_${index}` } };
  }
  if (cut) yield { kind: "cut" };
}

/** The search a tool call asks for, or null when it is not one. */
export function searchQuery(call: ToolCall): string | null {
  if (call.function.name !== "web_search") return null;
  const args = readArguments(call.function.arguments);
  const query = args && typeof args.query === "string" ? args.query.trim().slice(0, 300) : "";
  return query || null;
}

/**
 * A tool call's arguments as an object, or null when they cannot be read. Models sometimes put a
 * raw line break inside a long string, and a provider that replays the finished call can leave it
 * written twice (`{...}{...}`); both are read rather than refused, since a refused research call
 * once led Tensor to invent a quota to explain it.
 */
export function readArguments(raw: string | undefined): Record<string, unknown> | null {
  const text = (raw ?? "").trim() || "{}";
  const asObject = (value: string) => {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const direct = asObject(text);
  if (direct) return direct;
  // Raw control characters inside strings: escape them.
  let inString = false;
  let escaped = false;
  let mended = "";
  for (const char of text) {
    if (inString && !escaped && (char === "\n" || char === "\r" || char === "\t")) {
      mended += char === "\n" ? "\\n" : char === "\r" ? "\\r" : "\\t";
      continue;
    }
    if (escaped) escaped = false;
    else if (char === "\\") escaped = inString;
    else if (char === '"') inString = !inString;
    mended += char;
  }
  const fixed = asObject(mended);
  if (fixed) return fixed;
  // The same call written more than once: the first complete object is the call.
  const source = mended;
  let depth = 0;
  inString = false;
  escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (escaped) escaped = false;
    else if (char === "\\") escaped = inString;
    else if (char === '"') inString = !inString;
    else if (!inString && char === "{") depth += 1;
    else if (!inString && char === "}") {
      depth -= 1;
      if (depth === 0) return asObject(source.slice(0, index + 1));
    }
  }
  return null;
}

