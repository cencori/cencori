import { NextRequest, NextResponse } from "next/server";

import { apiKeyJson, ApiKeyError, createApiKey, listApiKeys } from "@/lib/tensor-api-keys";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** GET /api/tensor/api-keys — the person's live Tensor API keys (Settings → API keys on the web). */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  try {
    return json({ keys: (await listApiKeys(session.admin, session.user.id)).map(apiKeyJson) });
  } catch (error) {
    console.error("[Tensor API] Listing keys failed", error);
    return json({ error: "Your API keys could not be loaded. Try again.", code: "unavailable" }, 503);
  }
}

/** POST /api/tensor/api-keys — `{ name, webhook_url? }`: a new key, and its webhook's secret, each shown this once. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  try {
    const made = await createApiKey(session.admin, session.user.id, { name: body.name, webhook_url: body.webhook_url });
    return json({ key: apiKeyJson(made.row), secret: made.secret, webhook_secret: made.webhookSecret }, 201);
  } catch (error) {
    if (error instanceof ApiKeyError) return json({ error: error.message, code: error.code }, error.status);
    console.error("[Tensor API] Making a key failed", error);
    return json({ error: "The key could not be made. Try again.", code: "unavailable" }, 503);
  }
}
