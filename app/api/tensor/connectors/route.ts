import { after, NextRequest, NextResponse } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { tensorSiteOrigin, tensorSitePath } from "@/lib/tensor-cloud";
import { CONNECTOR_COLUMNS, publicConnector } from "@/lib/connectors/catalog-view";
import { X_SLUG, xApp } from "@/lib/tensor-x";
import { settleAfterConnecting } from "@/lib/tensor-connection-doubles";
import { listTensorConnections, startTensorConnection, tensorConnectorHome, TensorConnectorError } from "@/lib/tensor-connectors";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const PAGE = 48;

/** Doubled connections are put right after the answer, so nobody waits on it: the next look has them right. */
function settleLater(admin: Parameters<typeof tensorConnectorHome>[0], userId: string): void {
  const settle = async () => {
    const home = await tensorConnectorHome(admin).catch(() => null);
    if (home) await settleAfterConnecting(admin, home.projectId, userId);
  };
  try {
    after(settle);
  } catch {
    // Asked from inside Tensor's own turn (lib/tensor-actions.ts), where there is no answer to wait for.
    void settle();
  }
}

/**
 * GET /api/tensor/connectors — the person's connected apps, and a page of the apps they can
 * connect (`?q=` searches, `?cursor=` pages, `?category=` filters, `?slugs=a,b` picks particular
 * apps, `?sort=popular` puts the busiest first, `?limit=` asks for fewer than a page).
 */
export async function GET(req: NextRequest) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const params = req.nextUrl.searchParams;
  const q = (params.get("q") ?? "").trim().replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 64);
  const category = (params.get("category") ?? "").trim().slice(0, 64);
  const cursor = (params.get("cursor") ?? "").trim().slice(0, 128);
  const slugs = (params.get("slugs") ?? "").split(",").map((slug) => slug.trim().toLowerCase()).filter((slug) => /^[a-z0-9_-]{1,128}$/.test(slug)).slice(0, 60);
  const popular = params.get("sort") === "popular";
  const limit = Math.max(1, Math.min(PAGE, Number.parseInt(params.get("limit") ?? "", 10) || PAGE));
  try {
    let query = session.admin.from("connectors").select(CONNECTOR_COLUMNS).eq("status", "active").eq("connectable", true);
    // X once Cencori's own app there is set, not before: it could not be connected.
    if (!xApp()) query = query.neq("slug", X_SLUG);
    if (q) query = query.or(`name.ilike.%${q}%,slug.ilike.%${q}%`);
    if (category) query = query.contains("categories", [category]);
    if (slugs.length) query = query.in("slug", slugs);
    // By name, a page continues after the last slug; busiest first, it continues from an offset.
    const offset = popular ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
    if (cursor && !popular) query = query.gt("slug", cursor);
    const ordered = slugs.length
      ? query.limit(slugs.length)
      : popular
        ? query.order("tools_count", { ascending: false, nullsFirst: false }).order("slug").range(offset, offset + limit)
        : query.order("slug").limit(limit + 1);
    const [catalog, connections] = await Promise.all([
      ordered,
      listTensorConnections(session.admin, session.user.id),
    ]);
    settleLater(session.admin, session.user.id);
    const rows = (catalog.data ?? []) as Record<string, unknown>[];
    const page = rows.slice(0, slugs.length || limit);
    const more = !slugs.length && rows.length > limit;
    return json({
      connections,
      apps: page.map(publicConnector),
      next_cursor: more ? (popular ? String(offset + limit) : (page[page.length - 1]?.slug as string) ?? null) : null,
    });
  } catch (error) {
    console.error("[Tensor Connectors] Listing failed", error);
    return json({ error: "Connected apps could not be loaded. Try again.", code: "unavailable" }, 503);
  }
}

/**
 * POST /api/tensor/connectors — start connecting one app: `{ connector, site?, path? }`. Returns
 * the sign-in page to open; afterwards the browser comes back to the site and path given (the
 * web app), or to a page that closes itself (the desktop app). `lasting` asks for a link that can
 * be opened later, more than once (lib/tensor-connect-links.ts).
 */
export async function POST(req: NextRequest) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  const body = await req.json().catch(() => ({})) as { connector?: unknown; site?: unknown; path?: unknown; keys?: unknown; lasting?: unknown };
  const slug = typeof body.connector === "string" ? body.connector.trim().toLowerCase().slice(0, 128) : "";
  if (!slug) return json({ error: "Say which app to connect.", code: "invalid_request" }, 400);
  // An app that takes keys, with the keys typed into the fields the app showed: straight to Composio.
  if (body.keys && typeof body.keys === "object" && !Array.isArray(body.keys)) {
    try {
      const { connectTensorWithKeys } = await import("@/lib/tensor-connectors");
      const made = await connectTensorWithKeys(session.admin, session.user.id, slug, body.keys as Record<string, unknown>);
      return json({ connection_id: made.connectionId, authorize_url: null, status: made.status }, 201);
    } catch (error) {
      const { ComposioError } = await import("@/lib/integrations/composio");
      if (error instanceof TensorConnectorError) return json({ error: error.message, code: "not_found" }, error.status);
      if (error instanceof ComposioError && error.status < 500) return json({ error: error.message, code: "invalid_keys" }, 400);
      console.error("[Tensor Connectors] Connecting with keys failed");
      return json({ error: "That app could not be connected right now. Try again.", code: "unavailable" }, 502);
    }
  }
  const site = tensorSiteOrigin(body.site);
  const returnUrl = site ? new URL(tensorSitePath(body.path), site).toString() : null;
  try {
    // A button that stays in a chat gets a link that works whenever it is pressed, and Zoho's form
    // is explained first. GitHub has its own way in, and an app with no sign-in is ready at once.
    const { asksZohoRegion, connectLink } = await import("@/lib/tensor-connect-links");
    if (slug !== "github" && (body.lasting === true || asksZohoRegion(slug))) {
      const { data: app } = await session.admin.from("connectors").select("composio_auth").eq("slug", slug).maybeSingle();
      if ((app as { composio_auth?: string | null } | null)?.composio_auth !== "none") {
        const link = await connectLink(session.admin, session.user.id, slug, returnUrl);
        return json({ connection_id: link.connectionId, authorize_url: link.url, status: "pending" }, 201);
      }
    }
    const started = await startTensorConnection(session.admin, session.user.id, slug, returnUrl);
    return json({ connection_id: started.connectionId, authorize_url: started.authorizeUrl, status: started.status }, 201);
  } catch (error) {
    if (error instanceof TensorConnectorError) return json({ error: error.message, code: "not_found" }, error.status);
    console.error("[Tensor Connectors] Starting a connection failed", error);
    return json({ error: "That app could not be connected right now. Try again.", code: "unavailable" }, 502);
  }
}
