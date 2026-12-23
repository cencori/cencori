import { after, NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { mailWebhookUrl, readMailEvent, takeInMail, verifyMailSignature } from "@/lib/tensor-mail-alerts";

/**
 * A new email in someone's connected Gmail (lib/tensor-mail-alerts.ts). The sender wants its answer
 * within three seconds, so the email is looked at after it.
 */
export async function POST(request: NextRequest) {
  const raw = await request.text();
  let secret: string;
  try {
    const { composioWebhook } = await import("@/lib/integrations/composio");
    secret = (await composioWebhook(mailWebhookUrl())).secret;
  } catch (error) {
    console.error("[Tensor Mail] Reading the signing secret failed", error);
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }
  const headers = { id: request.headers.get("webhook-id"), timestamp: request.headers.get("webhook-timestamp"), signature: request.headers.get("webhook-signature") };
  if (!verifyMailSignature(secret, headers, raw)) return NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  const event = readMailEvent(raw);
  if (event) {
    after(() => takeInMail(createAdminClient(), event).catch((error) => console.error("[Tensor Mail] Looking at an email failed", String(error))));
  }
  return NextResponse.json({ ok: true });
}
