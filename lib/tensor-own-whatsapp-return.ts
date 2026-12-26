import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { finishOwnWhatsApp, OwnWhatsAppError, PASS_COOKIE } from "@/lib/tensor-own-whatsapp";

/** Back from Meta with someone's own WhatsApp: connected, then on to the page that says so. */
export async function ownWhatsAppReturn(req: NextRequest, redirectUri: string): Promise<NextResponse> {
  const params = req.nextUrl.searchParams;
  const code = params.get("code")?.trim();
  const page = `${(process.env.NEXT_PUBLIC_APP_URL || "https://cencori.com").replace(/\/$/, "")}/whatsapp-connected`;
  let failed = true;
  let chats = true;
  if (code) {
    try {
      ({ chats } = await finishOwnWhatsApp(createAdminClient(), { state: params.get("state"), nonce: req.cookies.get(PASS_COOKIE)?.value, code, redirectUri }));
      failed = false;
    } catch (error) {
      console.error("[Tensor Own WhatsApp] Connecting failed", error instanceof OwnWhatsAppError ? `refused: ${error.message}` : error instanceof Error ? error.message : "unknown");
      if (error instanceof OwnWhatsAppError && /answered by an assistant/.test(error.message)) return NextResponse.redirect(`${page}?whatsapp=failed&why=assistant`);
      if (error instanceof OwnWhatsAppError && /another Tensor account/.test(error.message)) return NextResponse.redirect(`${page}?whatsapp=failed&why=taken`);
    }
  }
  return NextResponse.redirect(`${page}?${failed ? "whatsapp=failed" : chats ? "own=1" : "own=1&chats=none"}`);
}
