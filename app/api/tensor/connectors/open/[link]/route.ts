import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { isAllowedReturnUrl, returnUrlWith } from "@/lib/embedded/oauth";
import { openConnectLink, type Opened } from "@/lib/tensor-connect-links";

/**
 * GET /api/tensor/connectors/open/{link} — a Connect button's link (lib/tensor-connect-links.ts):
 * starts a sign-in to the app and goes to it, however long the button has been in the chat. Zoho's
 * form is explained first. No session: the link is signed, and works for one connection alone.
 */
export async function GET(req: NextRequest, context: { params: Promise<{ link: string }> }) {
  const { link } = await context.params;
  let opened: Opened;
  try {
    opened = await openConnectLink(createAdminClient(), link, req.nextUrl.searchParams.get("go") === "1");
  } catch (error) {
    console.error("[Tensor Connectors] Opening a connect link failed", error);
    return page("<h1>That did not open</h1><p>The app’s sign-in is not answering right now. Wait a moment, then try again.</p>", 502);
  }
  if (opened.kind === "go") return leave(opened.url);
  if (opened.kind === "zoho") return page(ZOHO, 200);
  if (opened.kind === "connected") {
    return opened.returnUrl && isAllowedReturnUrl(opened.returnUrl)
      ? leave(returnUrlWith(opened.returnUrl, { status: "connected" }))
      : page("<h1>Connected</h1><p>You can close this window.</p>", 200);
  }
  return page("<h1>This link has ended</h1><p>Go back to Tensor and ask to connect the app again.</p>", 410);
}

const ZOHO = `<h1>Before you sign in to Zoho</h1>
<p>The next page asks for a <b>Domain Extension</b>. Leave it as <b>com</b>. It is not your email or your company’s domain.</p>
<p>Only change it if your Zoho address ends differently: for zoho.eu type <b>eu</b>, for zoho.in type <b>in</b>.</p>
<a href="?go=1">Continue</a>`;

function leave(url: string) {
  const answer = NextResponse.redirect(url, 302);
  answer.headers.set("Cache-Control", "no-store");
  return answer;
}

function page(body: string, status: number) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Tensor</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#555;background:#fff}main{box-sizing:border-box;width:100%;max-width:400px;padding:24px}h1{margin:0 0 12px;font-size:22px;line-height:1.25;font-weight:600;color:#111}p{margin:0 0 12px}b{font-weight:600;color:#111}a{display:block;margin-top:24px;padding:13px;border-radius:999px;background:#111;color:#fff;text-align:center;text-decoration:none;font-weight:600}@media (prefers-color-scheme:dark){body{background:#000;color:#a0a0a0}h1,b{color:#fff}a{background:#fff;color:#000}}</style>
</head><body><main>${body}</main></body></html>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
