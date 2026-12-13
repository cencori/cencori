import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { isAllowedReturnUrl, returnUrlWith } from "@/lib/embedded/oauth";
import { memoryHome } from "@/lib/tensor-memory";
import { finishRemoteConnection } from "@/lib/tensor-remote-connectors";

/**
 * GET /api/tensor/connectors/callback — where an app with its own MCP server (Metrifox) sends the
 * browser back after a Tensor user signs in to it. The state names the pending connection and the
 * nonce minted for this attempt; the code is exchanged here and the tokens kept on the connection.
 * Then back to the web app (`return_url`), or a page that closes itself (the desktop app).
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const admin = createAdminClient();
  const home = await memoryHome(admin);
  if (!home) return page("Connecting is not available right now. Try again later.", 503);
  const done = await finishRemoteConnection(admin, home.organizationId, {
    state: params.get("state") ?? "",
    code: params.get("code"),
    error: params.get("error"),
  });
  if (done.returnUrl && isAllowedReturnUrl(done.returnUrl)) {
    return NextResponse.redirect(returnUrlWith(done.returnUrl, done.ok
      ? { status: "connected", connection_id: done.connectionId }
      : { status: "error", error: "sign_in_failed", ...(done.connectionId ? { connection_id: done.connectionId } : {}) }), 302);
  }
  return done.ok ? page("Connected. You can close this window.", 200) : page(done.error, 400);
}

/** A plain page for a browser with nowhere to go back to; it closes itself when it can. */
function page(message: string, status: number) {
  const safe = message.replace(/[<>&"]/g, "");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tensor</title>
<style>:root{color-scheme:light dark}body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#666;background:#fff}@media (prefers-color-scheme:dark){body{background:#000;color:#999}}</style>
</head><body><p>${safe}</p>${status === 200 ? "<script>window.close();</script>" : ""}</body></html>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
