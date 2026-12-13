import { NextRequest, NextResponse } from "next/server";

import { apiKeyJson, ApiKeyError, revokeApiKey, updateApiKey } from "@/lib/tensor-api-keys";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
type Context = { params: Promise<{ id: string }> };

/** PATCH /api/tensor/api-keys/:id — `{ name?, webhook_url? }`. A webhook set anew or moved gets a new secret, shown this once. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  try {
    const changed = await updateApiKey(session.admin, session.user.id, (await context.params).id, { name: body.name, webhook_url: body.webhook_url });
    return json({ key: apiKeyJson(changed.row), webhook_secret: changed.webhookSecret });
  } catch (error) {
    if (error instanceof ApiKeyError) return json({ error: error.message, code: error.code }, error.status);
    console.error("[Tensor API] Changing a key failed", error);
    return json({ error: "The key could not be changed. Try again.", code: "unavailable" }, 503);
  }
}

/** DELETE /api/tensor/api-keys/:id — revokes the key at once. Its projects stay in the account. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  try {
    const revoked = await revokeApiKey(session.admin, session.user.id, (await context.params).id);
    return revoked ? json({ revoked: true }) : json({ error: "That key does not exist.", code: "not_found" }, 404);
  } catch (error) {
    console.error("[Tensor API] Revoking a key failed", error);
    return json({ error: "The key could not be revoked. Try again.", code: "unavailable" }, 503);
  }
}
