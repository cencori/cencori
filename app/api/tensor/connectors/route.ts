import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { tensorSiteOrigin, tensorSitePath } from "@/lib/tensor-cloud";
import { CONNECTOR_COLUMNS, publicConnector } from "@/lib/connectors/catalog-view";
import { listTensorConnections, startTensorConnection, TensorConnectorError } from "@/lib/tensor-connectors";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const PAGE = 48;

/**
 * GET /api/tensor/connectors — the person's connected apps, and a page of the apps they can
 * connect (`?q=` searches, `?cursor=` pages, `?category=` filters).
 */
export async function GET(req: NextRequest) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const params = req.nextUrl.searchParams;
  const q = (params.get("q") ?? "").trim().replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 64);
  const category = (params.get("category") ?? "").trim().slice(0, 64);
  const cursor = (params.get("cursor") ?? "").trim().slice(0, 128);
  try {
    let query = session.admin.from("connectors").select(CONNECTOR_COLUMNS).eq("status", "active").not("composio_toolkit", "is", null);
    if (q) query = query.or(`name.ilike.%${q}%,slug.ilike.%${q}%`);
    if (category) query = query.contains("categories", [category]);
    if (cursor) query = query.gt("slug", cursor);
    const [catalog, connections] = await Promise.all([
      query.order("slug").limit(PAGE + 1),
      listTensorConnections(session.admin, session.user.id),
    ]);
    const rows = (catalog.data ?? []) as Record<string, unknown>[];
    const page = rows.slice(0, PAGE);
    return json({
      connections,
      apps: page.map(publicConnector),
      next_cursor: rows.length > PAGE ? (page[page.length - 1]?.slug as string) ?? null : null,
    });
  } catch (error) {
    console.error("[Tensor Connectors] Listing failed", error);
    return json({ error: "Connected apps could not be loaded. Try again.", code: "unavailable" }, 503);
  }
}

/**
 * POST /api/tensor/connectors — start connecting one app: `{ connector, site?, path? }`. Returns
 * the sign-in page to open; afterwards the browser comes back to the site and path given (the
 * web app), or to a page that closes itself (the desktop app).
 */
export async function POST(req: NextRequest) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const body = await req.json().catch(() => ({})) as { connector?: unknown; site?: unknown; path?: unknown };
  const slug = typeof body.connector === "string" ? body.connector.trim().toLowerCase().slice(0, 128) : "";
  if (!slug) return json({ error: "Say which app to connect.", code: "invalid_request" }, 400);
  const site = tensorSiteOrigin(body.site);
  const returnUrl = site ? new URL(tensorSitePath(body.path), site).toString() : null;
  try {
    const started = await startTensorConnection(session.admin, session.user.id, slug, returnUrl);
    return json({ connection_id: started.connectionId, authorize_url: started.authorizeUrl, status: started.status }, 201);
  } catch (error) {
    if (error instanceof TensorConnectorError) return json({ error: error.message, code: "not_found" }, error.status);
    console.error("[Tensor Connectors] Starting a connection failed", error);
    return json({ error: "That app could not be connected right now. Try again.", code: "unavailable" }, 502);
  }
}
