import { readRequestTags } from "@/lib/gateway/request-tags";

/**
 * What Tensor tells the gateway about each model call, so the product's Cencori project shows its
 * traffic by person and by conversation in Observability (lib/gateway/request-tags.ts):
 *
 *   end user   the signed-in Tensor user (also sent as the body's `user`, for end-user billing)
 *   trace      a cloud task's id, or the chat the desktop app names with X-Cencori-Trace-Id
 *   tags       "tensor", where it ran ("cloud" or "desktop"), and the route ("helpers" etc.)
 *
 * Built from the verified session. The only things taken from the client are its chat id and the
 * chat's title, and the chat id is put under the user's own id: one user cannot add calls to
 * another's trace by naming it.
 */
export function tensorObservabilityHeaders(input: {
  userId: string;
  taskId?: string;
  route: string;
  incoming: Headers;
}): Record<string, string> {
  const client = readRequestTags(input.incoming);
  const traceId = input.taskId
    ? `tensor-task:${input.taskId}`
    : client.traceId
      ? `tensor:${input.userId}:${client.traceId}`.slice(0, 128)
      : null;
  const tags = ["tensor", input.taskId ? "cloud" : "desktop", input.route.replace(/[^a-z0-9._-]/gi, "-").toLowerCase()];
  return {
    "X-Cencori-User-Id": input.userId,
    "X-Cencori-Tags": [...new Set(tags.filter(Boolean))].join(","),
    ...(traceId ? { "X-Cencori-Trace-Id": traceId } : {}),
    ...(client.traceName ? { "X-Cencori-Trace-Name": client.traceName } : {}),
  };
}
