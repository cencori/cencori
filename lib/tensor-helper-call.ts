import "server-only";

import { NextRequest } from "next/server";

import { countTensorHelperCall } from "@/lib/config-cache";
import { HELPER_DAILY_LIMIT, HELPER_MAX_TOKENS, HELPER_MODEL } from "@/lib/tensor-helpers";

/**
 * A helper call Cencori's server makes itself, for a person, with nobody's app open: the same
 * cheap model, short answer and daily count as the app's own helper calls (lib/tensor-helpers.ts,
 * app/api/tensor/inference), sent to the gateway with the product's key.
 *
 * Null when it cannot be made (no key, the day's count used, the gateway failing): the caller
 * then does without.
 */
export async function serverHelperCall(
  userId: string,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  options: { route: string; taskId?: string; fetcher?: typeof fetch } = { route: "helpers" },
): Promise<string | null> {
  const key = process.env.BASECODE_GATEWAY_API_KEY?.trim();
  if (!key) return null;
  const count = await countTensorHelperCall(userId);
  if (count !== null && count > HELPER_DAILY_LIMIT) return null;

  const body = JSON.stringify({ max_tokens: HELPER_MAX_TOKENS, messages, model: HELPER_MODEL, stream: false, user: userId });
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "X-Cencori-Tags": ["tensor", "cloud", options.route.replace(/[^a-z0-9._-]/gi, "-").toLowerCase()].join(","),
    "X-Cencori-User-Id": userId,
    ...(options.taskId ? { "X-Cencori-Trace-Id": `tensor-task:${options.taskId}` } : {}),
  };
  try {
    const remote = process.env.BASECODE_GATEWAY_URL?.trim().replace(/\/+$/, "");
    let response: Response;
    if (remote || options.fetcher) {
      response = await (options.fetcher ?? fetch)(`${remote ?? "https://cencori.com/api/v1"}/chat/completions`, {
        body,
        headers,
        method: "POST",
        signal: AbortSignal.timeout(30_000),
      });
    } else {
      // In-process, as the inference route calls the gateway when it is this same deployment.
      const origin = (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://cencori.com").replace(/\/+$/, "");
      const { POST } = await import("@/app/api/v1/chat/completions/route");
      response = await POST(
        new NextRequest(`${origin}/api/v1/chat/completions`, { body, headers, method: "POST", signal: AbortSignal.timeout(30_000) }),
      );
    }
    if (!response.ok) return null;
    const said = (await response.json().catch(() => null)) as { choices?: Array<{ message?: { content?: unknown } }> } | null;
    const content = said?.choices?.[0]?.message?.content;
    return typeof content === "string" && content.trim() ? content.trim() : null;
  } catch (error) {
    console.error("[Tensor Helper] A server helper call failed", error);
    return null;
  }
}

/** A message the model sent back: its words, and the tools it asked for. */
export type ServerChatReply = {
  content: string | null;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
};

/**
 * One full model call Cencori's server makes for a person (not a helper): a chat model with tools,
 * attributed to them (`user`), so it is counted against the turn they have reserved. Null when it
 * cannot be made.
 */
export async function serverChatCall(
  userId: string,
  request: { model: string; messages: unknown[]; tools?: unknown[]; max_tokens: number },
  options: { route: string; taskId?: string; fetcher?: typeof fetch } = { route: "chat" },
): Promise<ServerChatReply | null> {
  const key = process.env.BASECODE_GATEWAY_API_KEY?.trim();
  if (!key) return null;
  const body = JSON.stringify({ ...request, ...(request.tools?.length ? { tool_choice: "auto" } : {}), stream: false, user: userId });
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "X-Cencori-Tags": ["tensor", "cloud", options.route.replace(/[^a-z0-9._-]/gi, "-").toLowerCase()].join(","),
    "X-Cencori-User-Id": userId,
    ...(options.taskId ? { "X-Cencori-Trace-Id": `tensor-task:${options.taskId}` } : {}),
  };
  try {
    const remote = process.env.BASECODE_GATEWAY_URL?.trim().replace(/\/+$/, "");
    let response: Response;
    if (remote || options.fetcher) {
      response = await (options.fetcher ?? fetch)(`${remote ?? "https://cencori.com/api/v1"}/chat/completions`, {
        body,
        headers,
        method: "POST",
        signal: AbortSignal.timeout(90_000),
      });
    } else {
      const origin = (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://cencori.com").replace(/\/+$/, "");
      const { POST } = await import("@/app/api/v1/chat/completions/route");
      response = await POST(new NextRequest(`${origin}/api/v1/chat/completions`, { body, headers, method: "POST", signal: AbortSignal.timeout(90_000) }));
    }
    if (!response.ok) {
      console.error("[Tensor Helper] A server chat call was refused", response.status);
      return null;
    }
    const said = (await response.json().catch(() => null)) as { choices?: Array<{ message?: ServerChatReply }> } | null;
    return said?.choices?.[0]?.message ?? null;
  } catch (error) {
    console.error("[Tensor Helper] A server chat call failed", error);
    return null;
  }
}
