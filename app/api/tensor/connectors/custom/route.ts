import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { tensorSiteOrigin, tensorSitePath } from "@/lib/tensor-cloud";
import { tensorConnectorHome } from "@/lib/tensor-connectors";
import { addCustomMcp, CustomMcpError, parseCustomMcpAuth } from "@/lib/tensor-custom-mcp";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * POST /api/tensor/connectors/custom — add an MCP server of the person's own:
 * `{ url, name?, token? | header_name? + header_value?, site?, path? }`. Returns the connection,
 * and the server's sign-in page when it signs in (then back to the site and path given).
 */
export async function POST(req: NextRequest) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return json({ error: "That request is invalid.", code: "invalid_request" }, 400);
  const site = tensorSiteOrigin(body.site);
  const returnUrl = site ? new URL(tensorSitePath(body.path), site).toString() : null;
  try {
    const auth = parseCustomMcpAuth(body);
    const home = await tensorConnectorHome(session.admin);
    const added = await addCustomMcp(session.admin, home, session.user.id, { url: body.url, name: body.name, auth, returnUrl });
    return json({
      connection_id: added.connectionId,
      connector: added.slug,
      name: added.name,
      status: added.status,
      authorize_url: added.authorizeUrl,
      tools: added.tools,
    }, 201);
  } catch (error) {
    if (error instanceof CustomMcpError) return json({ error: error.message, code: error.status === 409 ? "conflict" : error.status >= 500 ? "unreachable" : "invalid_request" }, error.status);
    console.error("[Tensor Connectors] Adding an MCP server failed", (error as Error)?.message);
    return json({ error: "That server could not be added right now. Try again.", code: "unavailable" }, 502);
  }
}
