import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { tensorSiteOrigin, tensorSitePath } from "@/lib/tensor-cloud";
import { tensorConnectorHome } from "@/lib/tensor-connectors";
import { CustomMcpError, reconnectCustomMcp } from "@/lib/tensor-custom-mcp";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** POST /api/tensor/connectors/custom/:id — sign in again to one of the person's own MCP servers: `{ site?, path? }`. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ connectionId: string }> }) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const { connectionId } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return json({ error: "Not found", code: "not_found" }, 404);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const site = tensorSiteOrigin(body.site);
  const returnUrl = site ? new URL(tensorSitePath(body.path), site).toString() : null;
  try {
    const home = await tensorConnectorHome(session.admin);
    const started = await reconnectCustomMcp(session.admin, home, session.user.id, connectionId, returnUrl);
    return json({ connection_id: started.connectionId, authorize_url: started.authorizeUrl, status: "pending" });
  } catch (error) {
    if (error instanceof CustomMcpError) return json({ error: error.message, code: error.status === 404 ? "not_found" : "invalid_request" }, error.status);
    console.error("[Tensor Connectors] Signing in to an MCP server again failed", (error as Error)?.message);
    return json({ error: "That server could not be reached right now. Try again.", code: "unavailable" }, 502);
  }
}
