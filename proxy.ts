import { getAuthUser } from "@/lib/auth/get-auth-user";
import { isBetterAuthEnabled } from "@/lib/auth/flags";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RESERVED_ORG_SLUGS, isReservedSlug } from "@/lib/reserved-slugs";
import { mainSiteSubdomainRedirect, marketingSubdomainFor, routeMarketingSubdomain } from "@/lib/marketing/subdomains";
import { adminInternalPath, adminOrigin, adminPublicPath, isAdminHostname, isAdminInternalPath } from "@/lib/admin/routing";
import { STUDIO_INTERNAL_PREFIX, isStudioHostname, isStudioPassThrough, studioInternalPath, studioOrigin } from "@/lib/studio/routing";
import {
  ACTIVE_ORG_COOKIE,
  ACTIVE_PROJECT_COOKIE,
  CONSOLE_BOOTSTRAP_PATH_PARAM,
  CONSOLE_INTERNAL_PREFIX,
  buildScopedConsolePath,
  getCanonicalConsoleRedirect,
  getConsoleOriginForHostname,
  getConsoleRoute,
  getConsoleSurface,
  isConsoleHostname,
  mainHostConsolePath,
} from "@/lib/console/routing";
import { getMainSiteUrl } from "@/lib/main-site-url";
import {
  getStatusOriginForHostname,
  isStatusHostname,
  statusInternalPath,
  statusPublicPath,
} from "@/lib/status-host";
import { sanitizeAuthRedirectTarget } from "@/lib/auth-redirect";
import { maintenanceResponse } from "@/lib/maintenance";
import { EDGE_STARTED_AT_HEADER } from "@/lib/gateway/performance";

const LAST_ORG_COOKIE = "cencori:last-org";
const LAST_ORG_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

/**
 * If `pathname` starts with what looks like an org slug (first segment
 * isn't a static-route reserved word and doesn't look like a file), return
 * that slug. Otherwise return null.
 */
function extractOrgSlugFromPath(pathname: string): string | null {
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length === 0) return null;
    const first = segments[0].toLowerCase();
    if (RESERVED_ORG_SLUGS.has(first)) return null;
    if (first.includes(".")) return null;
    return first;
}

/**
 * Rewrite the legacy /dashboard/organizations/* prod URL shape to the new
 * top-level shape. Returns the new pathname, or null if the path shouldn't
 * be rewritten.
 *
 * AI Gateway sub-routes moved: prompts/providers/custom-providers/cache/
 * playground used to live at the project root; they now live under
 * ai-gateway/. `models` moved from project-level to org-level.
 */
const AI_GATEWAY_PROJECT_ROUTES = new Set([
    "prompts",
    "providers",
    "custom-providers",
    "cache",
    "playground",
]);

function rewriteLegacyOrganizationsPath(pathname: string): string | null {
    // Strip leading slash, split, and drop empty segments.
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length < 2 || segments[0] !== "dashboard" || segments[1] !== "organizations") {
        return null;
    }

    // /dashboard/organizations — flat org list.
    if (segments.length === 2) return "/dashboard";

    // /dashboard/organizations/new — was org creation flow.
    if (segments.length === 3 && segments[2] === "new") return "/onboarding";

    const orgSlug = segments[2];

    // /dashboard/organizations/{orgSlug}
    if (segments.length === 3) return `/${orgSlug}`;

    const afterOrg = segments[3];

    // /dashboard/organizations/{orgSlug}/{non-projects sub} — org-scoped page.
    if (afterOrg !== "projects") {
        const subPath = segments.slice(3).join("/");
        return `/${orgSlug}/~/${subPath}`;
    }

    // afterOrg === "projects" from here.
    // /dashboard/organizations/{orgSlug}/projects
    if (segments.length === 4) return `/${orgSlug}/~/projects`;

    const afterProjects = segments[4];

    // /dashboard/organizations/{orgSlug}/projects/{new|import}[/rest]
    if (afterProjects === "new" || afterProjects === "import") {
        const rest = segments.slice(4).join("/");
        return `/${orgSlug}/~/projects/${rest}`;
    }

    // /dashboard/organizations/{orgSlug}/projects/{projectSlug}[/rest]
    const projectSlug = afterProjects;
    const projectRest = segments.slice(5);

    // Bare project overview.
    if (projectRest.length === 0) return `/${orgSlug}/${projectSlug}`;

    const projectSubRoute = projectRest[0];

    // Models moved from project-level to org-level.
    if (projectSubRoute === "models") {
        return `/${orgSlug}/~/ai-gateway/models`;
    }

    // AI Gateway routes were at project root; now nested under ai-gateway/.
    if (AI_GATEWAY_PROJECT_ROUTES.has(projectSubRoute)) {
        return `/${orgSlug}/${projectSlug}/ai-gateway/${projectRest.join("/")}`;
    }

    // Everything else passes through unchanged.
    return `/${orgSlug}/${projectSlug}/${projectRest.join("/")}`;
}

// Supabase config
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY!;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Security headers for all responses
const securityHeaders: Record<string, string> = {
  // Prevent clickjacking
  "X-Frame-Options": "DENY",
  // Prevent MIME type sniffing
  "X-Content-Type-Options": "nosniff",
  // XSS Protection (legacy browsers)
  "X-XSS-Protection": "1; mode=block",
  // Control referrer information
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // Restrict browser features
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  // Enforce HTTPS (HSTS) - 1 year with subdomains and preload
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  // Content Security Policy - prevent XSS and data injection
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.bachs.io https://www.googletagmanager.com https://*.i.posthog.com https://vercel.live https://*.vercel-scripts.com https://connect.facebook.net https://embed.usequality.app",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.bachs.io https://sandbox-api.bachs.io https://checkout.bachs.io https://api.openai.com https://api.anthropic.com https://generativelanguage.googleapis.com https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.i.posthog.com https://vercel.live wss://vercel.live https://status.outray.app https://flagswift.com https://graph.facebook.com https://*.facebook.com https://server.usequality.app",
    // cencori.com: the console previews the website widget, which is served from the main site.
    `frame-src 'self' https://cencori.com https://checkout.bachs.io https://www.youtube.com https://youtube.com https://www.facebook.com https://web.facebook.com https://*.facebook.com https://embed.usequality.app${process.env.NODE_ENV === "production" ? "" : " http://localhost:*"}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "),
};

/**
 * Apply security headers to a response
 */
function applySecurityHeaders(response: NextResponse): NextResponse {
  Object.entries(securityHeaders).forEach(([key, value]) => {
    response.headers.set(key, value);
  });
  return response;
}

function isProtectedApiPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/projects/") ||
    pathname.startsWith("/api/organizations/") ||
    pathname === "/api/github/repositories" ||
    pathname === "/api/internal/metrics/overview" ||
    pathname === "/api/internal/admins/verify"
  );
}

function isLocalHostname(domain: string): boolean {
  return (
    domain === "localhost" ||
    domain.endsWith(".localhost") ||
    domain === "127.0.0.1" ||
    domain === "::1"
  );
}

/** Memory shipped — see the per-item gates below. */
function isLocalRagPath(pathname: string): boolean {
  // /api/ai/rag was grouped with the memory block but is not part of the
  // memory contract; it stays local-only until its own launch decision.
  return pathname === "/api/ai/rag";
}

/**
 * Page paths that require a session. Exact match or `${prefix}/…`.
 *
 * `/internal` is intentionally absent: app/internal/layout.tsx renders its own
 * sign-in form in place when there's no user, so redirecting to /login here
 * would make the internal panel unreachable.
 */
const PROTECTED_PAGE_PREFIXES = ["/dashboard", "/account", "/onboarding"];

function isProtectedPagePath(pathname: string): boolean {
  return PROTECTED_PAGE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Auth entry points. Exact match only (trailing slash tolerated) — sub-paths
 * like `/signup/verify` are part of an in-progress flow and must not bounce.
 */
const AUTH_PAGE_PATHS = ["/login", "/signup"];

function normalizeAuthPath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
}

function isAuthPagePath(pathname: string): boolean {
  return AUTH_PAGE_PATHS.includes(normalizeAuthPath(pathname));
}

/**
 * Destination for an already-signed-in visitor landing on /login or /signup.
 * Honors a safe `?redirect=` target, otherwise falls back to /dashboard.
 * Only relative same-origin paths are honored here besides explicit
 * cencori.com absolute URLs (open-redirect defense). Auth pages themselves
 * are never valid targets — they would loop.
 */
function resolveSignedInDestination(
  redirectParam: string | null,
  origin: string,
  currentHostname: string,
): string {
  const fallback = "/dashboard";
  if (!redirectParam) return fallback;
  const raw = redirectParam.trim();
  if (!raw) return fallback;

  if (raw.startsWith("/") && !raw.startsWith("//")) {
    try {
      const target = new URL(raw, origin);
      if (isAuthPagePath(target.pathname)) return fallback;
      return `${target.pathname}${target.search}${target.hash}`;
    } catch {
      return fallback;
    }
  }

  try {
    const candidate = new URL(raw);
    const targetHost = candidate.hostname.toLowerCase();
    const current = currentHostname.toLowerCase();
    const allowed =
      targetHost === current ||
      targetHost === "cencori.com" ||
      targetHost.endsWith(".cencori.com");
    if (!allowed) return fallback;
    if (isAuthPagePath(candidate.pathname)) return fallback;
    return candidate.toString();
  } catch {
    return fallback;
  }
}

/**
 * Refresh whenever the visitor actually has a session.
 *
 * This used to list `/dashboard` and `/internal` — but the URL polish handled
 * further down this same file moved the app to top-level `/{orgSlug}/*`, and
 * this predicate was never updated with it. The result: the entire dashboard
 * ran with no server-side token refresh, leaning on the browser client's
 * `autoRefreshToken` timer alone. That timer is exactly what mobile Safari
 * freezes when you switch apps, so the token would go stale with nothing to
 * renew it, and the session guard bounced the user to /login.
 *
 * Keying off the cookie instead of a path list means anonymous marketing and
 * docs traffic still skips the round-trip to Supabase, while every signed-in
 * request gets its session renewed no matter which URL shape it uses.
 */
function shouldRefreshAuthSession(
  pathname: string,
  isScanSubdomain: boolean,
  needsApiAccessCheck: boolean,
  isScanAuthPath: boolean,
  hasSessionCookie: boolean,
  isFile: boolean,
): boolean {
  if (needsApiAccessCheck) {
    return true;
  }

  if (isScanSubdomain && isScanAuthPath) {
    return false;
  }

  return hasSessionCookie && !isFile;
}

function extractProjectId(pathname: string): string | null {
  const match = pathname.match(/^\/api\/projects\/([^/]+)/);
  return match?.[1] || null;
}

function extractOrgSlug(pathname: string): string | null {
  const match = pathname.match(/^\/api\/organizations\/([^/]+)/);
  return match?.[1] || null;
}

async function canAccessOrganization(
  adminClient: SupabaseClient,
  userId: string,
  orgSlug: string,
): Promise<{ allowed: boolean; status?: number }> {
  const { data: orgData, error: orgError } = await adminClient
    .from("organizations")
    .select("id, owner_id")
    .eq("slug", orgSlug)
    .maybeSingle();
  const org = orgData as { id: string; owner_id: string | null } | null;

  if (orgError) {
    console.error("[Middleware] Organization lookup failed:", orgError);
    return { allowed: false, status: 500 };
  }

  if (!org) {
    return { allowed: false, status: 404 };
  }

  if (org.owner_id === userId) {
    return { allowed: true };
  }

  const { data: membership, error: membershipError } = await adminClient
    .from("organization_members")
    .select("user_id")
    .eq("organization_id", org.id)
    .eq("user_id", userId)
    .maybeSingle();

  if (membershipError) {
    console.error(
      "[Middleware] Organization membership check failed:",
      membershipError,
    );
    return { allowed: false, status: 500 };
  }

  return { allowed: !!membership, status: membership ? 200 : 403 };
}

async function canAccessProject(
  adminClient: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<{ allowed: boolean; status?: number }> {
  const { data: projectData, error: projectError } = await adminClient
    .from("projects")
    .select("id, organization_id, organizations!inner(owner_id)")
    .eq("id", projectId)
    .maybeSingle();
  const project = projectData as {
    organization_id: string;
    organizations: { owner_id?: string | null } | null;
  } | null;

  if (projectError) {
    console.error("[Middleware] Project lookup failed:", projectError);
    return { allowed: false, status: 500 };
  }

  if (!project) {
    return { allowed: false, status: 404 };
  }

  const ownerId =
    (project.organizations as { owner_id?: string } | null)?.owner_id || null;
  if (ownerId === userId) {
    return { allowed: true };
  }

  const { data: membership, error: membershipError } = await adminClient
    .from("organization_members")
    .select("user_id")
    .eq("organization_id", project.organization_id)
    .eq("user_id", userId)
    .maybeSingle();

  if (membershipError) {
    console.error(
      "[Middleware] Project membership check failed:",
      membershipError,
    );
    return { allowed: false, status: 500 };
  }

  return { allowed: !!membership, status: membership ? 200 : 403 };
}

/**
 * The /api paths the proxy handled before the matcher took in all of /api for
 * maintenance mode. Every other /api path only gets the maintenance check.
 */
function isProxiedApiPath(pathname: string): boolean {
  return (
    /^\/api\/(projects|organizations|memory|v1\/memory)(\/|$)/.test(pathname) ||
    pathname === "/api/github/repositories" ||
    pathname === "/api/github/detect" ||
    pathname === "/api/ai/rag" ||
    pathname === "/api/internal/metrics/overview" ||
    pathname === "/api/internal/admins/verify"
  );
}

export async function proxy(request: NextRequest) {
  const edgeStartedAt = Date.now();
  const hostname = request.headers.get("host") ?? "";
  const domain = hostname.split(":")[0].toLowerCase();

  // Maintenance mode (RFC-0001 cutover) comes before everything else. The
  // status host stays up so people can follow the window.
  if (!isStatusHostname(hostname)) {
    const maintenance = await maintenanceResponse(request);
    if (maintenance) return applySecurityHeaders(maintenance);
  }
  if (/^\/api/.test(request.nextUrl.pathname) && !isProxiedApiPath(request.nextUrl.pathname)) {
    // Lets the gateway routes report how long they waited on this middleware (Server-Timing "edge").
    const headers = new Headers(request.headers);
    headers.set(EDGE_STARTED_AT_HEADER, String(edgeStartedAt));
    return NextResponse.next({ request: { headers } });
  }
  const isConsoleSubdomain = isConsoleHostname(hostname);
  // studio.cencori.com: the business owners' app (lib/studio/routing.ts).
  const isStudioSubdomain = isStudioHostname(hostname);
  const isScanSubdomain =
    domain === "scan.cencori.com" ||
    domain === "scan.localhost" ||
    domain === "scaan.cencori.com" ||
    domain === "scaan.localhost";

  // 2. Determine Response (Rewrite vs Next)
  let rewriteUrl: URL | null = null;
  let response = NextResponse.next({
    request: { headers: request.headers },
  });

  const pathname = request.nextUrl.pathname;

  // A provider return that missed /auth/callback (Supabase Site-URL fallback
  // to the marketing root, stale bookmark) strands its single-use code on a
  // page that never exchanges it — the user stares at cencori.com with ?code=
  // and can't do anything. Forward it to the callback on the same host,
  // preserving the page as `next`; the callback exchanges the code and
  // bounces console-only paths to the console counterpart. Scan keeps its own
  // auth and has no /auth/callback route, so it is excluded.
  if (
    request.method === "GET" &&
    !isScanSubdomain &&
    !(pathname.includes(".") && !pathname.startsWith("/.well-known")) &&
    pathname !== "/auth/callback" &&
    (request.nextUrl.searchParams.has("code") || request.nextUrl.searchParams.has("token_hash"))
  ) {
    const callbackUrl = request.nextUrl.clone();
    callbackUrl.pathname = "/auth/callback";
    const residueFree =
      sanitizeAuthRedirectTarget(`${pathname}${request.nextUrl.search}`) ?? pathname;
    callbackUrl.search = "";
    for (const key of ["code", "token_hash", "type"] as const) {
      const value = request.nextUrl.searchParams.get(key);
      if (value) callbackUrl.searchParams.set(key, value);
    }
    callbackUrl.searchParams.set("next", residueFree);
    return applySecurityHeaders(NextResponse.redirect(callbackUrl));
  }

  // The console host is dashboard-only. Public documentation always lives on
  // the main site, including in local development.
  if (isConsoleSubdomain && (pathname === "/docs" || pathname.startsWith("/docs/"))) {
    const docsUrl = new URL(getMainSiteUrl(pathname, request.nextUrl.origin));
    docsUrl.search = request.nextUrl.search;
    return applySecurityHeaders(NextResponse.redirect(docsUrl, 308));
  }

  // status.cencori.com serves the branded status page at its root. Old
  // /status/* links redirect to clean paths; anything else belongs to the main
  // site. The main site's /status pages redirect to the subdomain.
  if (!(pathname.includes(".") && !pathname.startsWith("/.well-known")) && !pathname.startsWith("/api/")) {
    if (isStatusHostname(hostname)) {
      const publicPath = statusPublicPath(pathname);
      if (publicPath) {
        const cleanUrl = request.nextUrl.clone();
        cleanUrl.pathname = publicPath;
        return applySecurityHeaders(NextResponse.redirect(cleanUrl, 308));
      }
      if (pathname === "/" || pathname === "/history" || /^\/incidents\/[^/]+$/.test(pathname)) {
        const statusUrl = request.nextUrl.clone();
        statusUrl.pathname = statusInternalPath(pathname);
        return applySecurityHeaders(NextResponse.rewrite(statusUrl));
      }
      const mainUrl = new URL(getMainSiteUrl(pathname, "https://cencori.com"));
      if (domain === "status.localhost") {
        mainUrl.protocol = "http:";
        mainUrl.host = hostname.replace(/^status\./, "");
      }
      mainUrl.search = request.nextUrl.search;
      return applySecurityHeaders(NextResponse.redirect(mainUrl, 308));
    }

    const statusPath = statusPublicPath(pathname);
    const statusOrigin = statusPath ? getStatusOriginForHostname(hostname) : null;
    if (statusPath && statusOrigin) {
      const statusUrl = new URL(statusPath, statusOrigin);
      statusUrl.search = request.nextUrl.search;
      return applySecurityHeaders(NextResponse.redirect(statusUrl, 308));
    }
  }

  // Internal console routes are implementation details. Canonical console
  // URLs are rewritten to them below, but they should never be bookmarkable or
  // exposed directly on any host.
  if (pathname === CONSOLE_INTERNAL_PREFIX || pathname.startsWith(`${CONSOLE_INTERNAL_PREFIX}/`)) {
    const notFoundUrl = request.nextUrl.clone();
    notFoundUrl.pathname = "/404";
    return applySecurityHeaders(NextResponse.rewrite(notFoundUrl, { status: 404 }));
  }

  if (
    !isLocalHostname(domain) &&
    isLocalRagPath(pathname)
  ) {
    if (pathname.startsWith("/api/")) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Not found" }, { status: 404 }),
      );
    }

    const notFoundUrl = request.nextUrl.clone();
    notFoundUrl.pathname = "/404";
    return applySecurityHeaders(NextResponse.rewrite(notFoundUrl, { status: 404 }));
  }

  const needsApiAccessCheck = isProtectedApiPath(pathname);
  const isScanAuthPath =
    pathname === "/signup" ||
    pathname.startsWith("/signup/") ||
    pathname === "/login" ||
    pathname.startsWith("/login/");
  // Skip rewriting for static files (images, etc)
  // If it has a dot and isn't just a hidden file/folder (like .well-known), assume it's a file
  const isFile = pathname.includes(".") && !pathname.startsWith("/.well-known");

  // admin.cencori.com serves the internal panel (app/internal) from its root
  // (lib/admin/routing.ts). Handled here, before the console and auth rules,
  // which would read /settings, /usage etc. as console pages: the panel's
  // layout does its own sign-in and access check.
  if (!isFile && isAdminHostname(hostname)) {
    if (isAdminInternalPath(pathname)) {
      const cleanUrl = request.nextUrl.clone();
      cleanUrl.pathname = adminPublicPath(pathname);
      return applySecurityHeaders(NextResponse.redirect(cleanUrl, 308));
    }
    const internal = adminInternalPath(pathname);
    if (internal) {
      const url = request.nextUrl.clone();
      url.pathname = internal;
      return applySecurityHeaders(NextResponse.rewrite(url));
    }
  }
  // /internal on any other cencori host moves to the admin host.
  if (!isFile && !isAdminHostname(hostname) && isAdminInternalPath(pathname)) {
    const origin = adminOrigin(hostname);
    if (origin) {
      const url = new URL(adminPublicPath(pathname), origin);
      url.search = request.nextUrl.search;
      return applySecurityHeaders(NextResponse.redirect(url, 308));
    }
  }

  // The two front doors: cencori.com/developers and /business moved to their own
  // subdomains, which serve their own pages and send everything else to cencori.com.
  const mainSiteMove = isFile ? null : mainSiteSubdomainRedirect(domain, pathname);
  if (mainSiteMove) {
    const movedUrl = request.nextUrl.clone();
    movedUrl.host = mainSiteMove.host;
    movedUrl.port = "";
    movedUrl.protocol = "https:";
    movedUrl.pathname = mainSiteMove.pathname;
    return applySecurityHeaders(NextResponse.redirect(movedUrl, 308));
  }
  const frontDoor = isFile ? null : marketingSubdomainFor(domain);
  if (frontDoor) {
    const route = routeMarketingSubdomain(frontDoor, pathname);
    if (route.kind === "rewrite") {
      const url = request.nextUrl.clone();
      url.pathname = route.pathname;
      return applySecurityHeaders(NextResponse.rewrite(url));
    }
    const target = request.nextUrl.clone();
    target.pathname = route.pathname;
    if (route.host === "main") {
      // developers.localhost:3000 → localhost:3000; developers.cencori.com → cencori.com.
      target.hostname = domain.endsWith(".localhost") ? "localhost" : "cencori.com";
    } else {
      target.host = hostname;
    }
    return applySecurityHeaders(NextResponse.redirect(target, route.host === "main" ? 307 : 308));
  }

  if (isConsoleSubdomain && !isFile && (pathname === "/" || pathname === "")) {
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = "/home";
    return applySecurityHeaders(NextResponse.redirect(homeUrl, 308));
  }

  if (
    isConsoleSubdomain &&
    !isFile &&
    (pathname === "/embedded-agents" || pathname === "/embedded-agents/")
  ) {
    const agentsUrl = request.nextUrl.clone();
    agentsUrl.pathname = "/agents";
    return applySecurityHeaders(NextResponse.redirect(agentsUrl, 308));
  }

  if (isConsoleSubdomain && !isFile) {
    const canonical = getCanonicalConsoleRedirect(pathname);
    if (canonical) {
      const canonicalUrl = request.nextUrl.clone();
      canonicalUrl.pathname = canonical.canonicalPath;
      if (canonical.settingsTab) {
        canonicalUrl.searchParams.set("tab", canonical.settingsTab);
      }

      const redirectResponse = NextResponse.redirect(canonicalUrl, 308);
      const cookieOptions = {
        httpOnly: true,
        maxAge: LAST_ORG_MAX_AGE,
        path: "/",
        sameSite: "lax" as const,
        secure: domain.endsWith("cencori.com"),
      };

      redirectResponse.cookies.set(
        ACTIVE_ORG_COOKIE,
        canonical.organizationSlug,
        cookieOptions,
      );
      redirectResponse.cookies.set(
        LAST_ORG_COOKIE,
        canonical.organizationSlug,
        cookieOptions,
      );

      if (canonical.projectSlug) {
        redirectResponse.cookies.set(
          ACTIVE_PROJECT_COOKIE,
          canonical.projectSlug,
          cookieOptions,
        );
      } else {
        redirectResponse.cookies.set(ACTIVE_PROJECT_COOKIE, "", {
          ...cookieOptions,
          maxAge: 0,
        });
      }

      return applySecurityHeaders(redirectResponse);
    }
  }

  // Dashboard retirement — the main site is marketing/docs only. All
  // authenticated product URLs live on console.cencori.com (or
  // console.localhost in dev). Redirect main-host dashboard shapes to the
  // console host in one hop, seeding the active-workspace cookies so the
  // flat console URL (/home, /logs, /billing, …) resolves immediately.
  // Preview deployments (*.vercel.app) have no console counterpart, so they
  // keep the legacy same-host behavior via the compat blocks below.
  // Studio's pages only on its own host (before the console redirects below,
  // which would read "studio-app" as an organization).
  if (!isStudioSubdomain && !isFile && (pathname === STUDIO_INTERNAL_PREFIX || pathname.startsWith(`${STUDIO_INTERNAL_PREFIX}/`))) {
    const url = new URL(studioOrigin(hostname));
    url.pathname = pathname.slice(STUDIO_INTERNAL_PREFIX.length) || "/";
    url.search = request.nextUrl.search;
    return applySecurityHeaders(NextResponse.redirect(url, 308));
  }

  const consoleOrigin = getConsoleOriginForHostname(hostname);
  if (consoleOrigin && !isConsoleSubdomain && !isFile && !isScanSubdomain) {
    const buildConsoleRedirect = (
      canonicalPath: string,
      organizationSlug: string | null,
      projectSlug: string | null,
      settingsTab?: "api",
    ) => {
      const url = new URL(canonicalPath, consoleOrigin);
      url.search = request.nextUrl.search;
      if (settingsTab) url.searchParams.set("tab", settingsTab);
      const redirectResponse = NextResponse.redirect(url, 308);
      const cookieOptions = {
        httpOnly: true,
        maxAge: LAST_ORG_MAX_AGE,
        path: "/",
        sameSite: "lax" as const,
        secure: url.protocol === "https:",
      };
      if (organizationSlug) {
        redirectResponse.cookies.set(ACTIVE_ORG_COOKIE, organizationSlug, cookieOptions);
        redirectResponse.cookies.set(LAST_ORG_COOKIE, organizationSlug, cookieOptions);
      }
      if (projectSlug) {
        redirectResponse.cookies.set(ACTIVE_PROJECT_COOKIE, projectSlug, cookieOptions);
      } else if (organizationSlug) {
        redirectResponse.cookies.set(ACTIVE_PROJECT_COOKIE, "", {
          ...cookieOptions,
          maxAge: 0,
        });
      }
      return applySecurityHeaders(redirectResponse);
    };

    const redirectHostOnly = (targetPath: string) => {
      const url = new URL(targetPath, consoleOrigin);
      url.search = request.nextUrl.search;
      return applySecurityHeaders(NextResponse.redirect(url, 308));
    };

    // Console pages on the main host (/home, /logs, /billing, …): a bookmark,
    // a typed address or the browser's autocomplete. They have no page here,
    // and the organization route read them as an organization called "home".
    const consolePath = mainHostConsolePath(pathname);
    if (consolePath) {
      return redirectHostOnly(consolePath);
    }

    // /dashboard -> console /home (workspace resolves via cookies/server).
    if (pathname === "/dashboard" || pathname === "/dashboard/") {
      return redirectHostOnly("/home");
    }

    // /account/* and /onboarding* are app routes — move them to console.
    if (
      pathname === "/account" ||
      pathname.startsWith("/account/") ||
      pathname === "/onboarding" ||
      pathname.startsWith("/onboarding/")
    ) {
      return redirectHostOnly(pathname);
    }

    // /dashboard/agent-setup is an authenticated token flow — console-only.
    if (pathname === "/dashboard/agent-setup" || pathname.startsWith("/dashboard/agent-setup/")) {
      return redirectHostOnly(pathname);
    }

    // Legacy /dashboard/organizations/* -> rewrite to new shape, then to console flat.
    if (pathname.startsWith("/dashboard/organizations")) {
      const rewritten = rewriteLegacyOrganizationsPath(pathname);
      if (rewritten) {
        if (rewritten === "/dashboard") return redirectHostOnly("/home");
        if (rewritten === "/onboarding") return redirectHostOnly("/onboarding");
        const canonical = getCanonicalConsoleRedirect(rewritten);
        if (canonical) {
          return buildConsoleRedirect(
            canonical.canonicalPath,
            canonical.organizationSlug,
            canonical.projectSlug,
            canonical.settingsTab,
          );
        }
        return redirectHostOnly(rewritten);
      }
    }

    // Legacy /dashboard/{org}/* polish -> strip prefix, then to console flat.
    if (pathname.startsWith("/dashboard/")) {
      const segments = pathname.split("/").filter(Boolean);
      if (segments.length >= 2) {
        const firstAfter = segments[1];
        const ACCOUNT_ROUTES = new Set([
          "profile",
          "settings",
          "connected-accounts",
          "security",
        ]);
        if (ACCOUNT_ROUTES.has(firstAfter)) {
          const rest = segments.slice(2).join("/");
          return redirectHostOnly("/account/" + firstAfter + (rest ? "/" + rest : ""));
        }
        const stripped = "/" + segments.slice(1).join("/");
        const canonical = getCanonicalConsoleRedirect(stripped);
        if (canonical) {
          return buildConsoleRedirect(
            canonical.canonicalPath,
            canonical.organizationSlug,
            canonical.projectSlug,
            canonical.settingsTab,
          );
        }
        // Single-segment /dashboard/{org} -> console /home with org context.
        const orgSlug = extractOrgSlugFromPath(stripped);
        if (orgSlug && stripped.split("/").filter(Boolean).length === 1) {
          return buildConsoleRedirect("/home", orgSlug, null);
        }
        return redirectHostOnly(stripped);
      }
    }

    // Top-level /{org}/* dashboard routes -> console flat URLs.
    if (!pathname.startsWith("/api/")) {
      const orgSlug = extractOrgSlugFromPath(pathname);
      if (orgSlug) {
        const canonical = getCanonicalConsoleRedirect(pathname);
        if (canonical) {
          return buildConsoleRedirect(
            canonical.canonicalPath,
            canonical.organizationSlug,
            canonical.projectSlug,
            canonical.settingsTab,
          );
        }
        const segments = pathname.split("/").filter(Boolean);
        // Bare /{org} -> console /home with org context.
        if (segments.length === 1) {
          return buildConsoleRedirect("/home", orgSlug, null);
        }
        // Scoped routes without a flat equivalent (e.g. /{org}/~/projects/new)
        // still move to the console host; the console serves the scoped tree
        // as a compat alias and canonicalizes where possible.
        return redirectHostOnly(pathname);
      }
    }
  }

  // Canonicalize scan subdomain paths:
  // - /scan      -> /
  // - /scan/*    -> /*
  if (isScanSubdomain && !isFile) {
    if (pathname === "/scan" || pathname === "/scan/") {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/";
      const redirectResponse = NextResponse.redirect(redirectUrl, 308);
      return applySecurityHeaders(redirectResponse);
    }

    if (pathname.startsWith("/scan/")) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = pathname.replace(/^\/scan/, "") || "/";
      const redirectResponse = NextResponse.redirect(redirectUrl, 308);
      return applySecurityHeaders(redirectResponse);
    }
  }

  // Legacy prod compat (pre-URL-polish) — /dashboard/organizations/* was the
  // shape that shipped to production before the redesign. Every external
  // bookmark, transactional email, or third-party integration lands here.
  //
  //   /dashboard/organizations                                    -> /dashboard
  //   /dashboard/organizations/new                                -> /onboarding
  //   /dashboard/organizations/{org}                              -> /{org}
  //   /dashboard/organizations/{org}/{sub}                        -> /{org}/~/{sub}
  //   /dashboard/organizations/{org}/projects                     -> /{org}/~/projects
  //   /dashboard/organizations/{org}/projects/new                 -> /{org}/~/projects/new
  //   /dashboard/organizations/{org}/projects/import/*            -> /{org}/~/projects/import/*
  //   /dashboard/organizations/{org}/projects/{proj}              -> /{org}/{proj}
  //   /dashboard/organizations/{org}/projects/{proj}/{sub}        -> /{org}/{proj}/{sub}
  //   /dashboard/organizations/{org}/projects/{proj}/prompts/*    -> /{org}/{proj}/ai-gateway/prompts/*
  //   /dashboard/organizations/{org}/projects/{proj}/providers    -> /{org}/{proj}/ai-gateway/providers
  //   /dashboard/organizations/{org}/projects/{proj}/custom-providers -> /{org}/{proj}/ai-gateway/custom-providers
  //   /dashboard/organizations/{org}/projects/{proj}/cache        -> /{org}/{proj}/ai-gateway/cache
  //   /dashboard/organizations/{org}/projects/{proj}/playground   -> /{org}/{proj}/ai-gateway/playground
  //   /dashboard/organizations/{org}/projects/{proj}/models       -> /{org}/~/ai-gateway/models
  if (!isFile && !isScanSubdomain && pathname.startsWith("/dashboard/organizations")) {
    const rewritten = rewriteLegacyOrganizationsPath(pathname);
    if (rewritten) {
      const url = request.nextUrl.clone();
      url.pathname = rewritten;
      return applySecurityHeaders(NextResponse.redirect(url, 308));
    }
  }

  // URL polish (2026-07) — legacy /dashboard/* URLs redirect to the new shape.
  //   /dashboard/{orgSlug}/*        -> /{orgSlug}/*
  //   /dashboard/profile            -> /account/profile
  //   /dashboard/settings           -> /account/settings
  //   /dashboard/connected-accounts -> /account/connected-accounts
  //   /dashboard/security           -> /account/security
  // Preserved: /dashboard, /dashboard/agent-setup
  if (!isFile && !isScanSubdomain && pathname.startsWith("/dashboard/")) {
    const segments = pathname.split("/").filter(Boolean);
    // segments[0] === "dashboard"; segments[1] is the first segment after.
    if (segments.length >= 2) {
      const firstAfter = segments[1];
      const KEEP_UNDER_DASHBOARD = new Set(["agent-setup"]);
      const ACCOUNT_ROUTES = new Set([
        "profile",
        "settings",
        "connected-accounts",
        "security",
      ]);
      if (!KEEP_UNDER_DASHBOARD.has(firstAfter)) {
        const redirectUrl = request.nextUrl.clone();
        if (ACCOUNT_ROUTES.has(firstAfter)) {
          const rest = segments.slice(2).join("/");
          redirectUrl.pathname =
            "/account/" + firstAfter + (rest ? "/" + rest : "");
        } else {
          // Everything else is treated as an org slug at the root.
          redirectUrl.pathname = "/" + segments.slice(1).join("/");
        }
        return applySecurityHeaders(NextResponse.redirect(redirectUrl, 308));
      }
    }
  }

  if (!isFile) {
    const consoleRoute = isConsoleSubdomain ? getConsoleRoute(pathname) : null;

    // The console keeps tenant IDs out of visible URLs. Internally, the mature
    // org/project route tree remains the single implementation. Existing
    // slug-based URLs continue to work as compatibility aliases.
    if (consoleRoute) {
      const url = request.nextUrl.clone();
      // A reserved word is never a workspace (an older redirect could save one).
      const savedOrganization = request.cookies.get(ACTIVE_ORG_COOKIE)?.value ?? null;
      const organizationSlug = savedOrganization && !isReservedSlug(savedOrganization) ? savedOrganization : null;
      const projectSlug = request.cookies.get(ACTIVE_PROJECT_COOKIE)?.value ?? null;
      const scopedPath = organizationSlug
        ? buildScopedConsolePath(consoleRoute, organizationSlug, projectSlug)
        : null;

      if (scopedPath) {
        url.pathname = scopedPath;
      } else if (consoleRoute.canonicalPath === "/home") {
        // /home can resolve a first workspace server-side and seeds the active
        // context on the client for all later flat routes.
        url.pathname = `${CONSOLE_INTERNAL_PREFIX}/home`;
      } else {
        // A direct deep link before the workspace cookie exists resolves the
        // workspace server-side and redirects through the slug URL, which the
        // canonical redirect above turns back into this URL with cookies set.
        url.pathname = `${CONSOLE_INTERNAL_PREFIX}/bootstrap`;
        url.searchParams.set(CONSOLE_BOOTSTRAP_PATH_PARAM, consoleRoute.canonicalPath);
      }
      rewriteUrl = url;
      response = NextResponse.rewrite(url);
    }
    // Studio pages are served from the subdomain's root; sign-in and the API pass through.
    else if (isStudioSubdomain) {
      const internal = studioInternalPath(pathname);
      if (internal) {
        const url = request.nextUrl.clone();
        url.pathname = internal;
        rewriteUrl = url;
        response = NextResponse.rewrite(url);
      }
    }
    // Handle pitch subdomain
    else if (domain === "pitch.cencori.com" || domain === "pitch.localhost") {
      const url = request.nextUrl.clone();
      url.pathname = `/pitch${url.pathname}`;
      rewriteUrl = url;
      response = NextResponse.rewrite(url);
    }
    // Handle links subdomain (event link-in-bio page)
    else if (domain === "links.cencori.com" || domain === "links.localhost") {
      const url = request.nextUrl.clone();
      url.pathname = `/links${url.pathname === "/" ? "" : url.pathname}`;
      rewriteUrl = url;
      response = NextResponse.rewrite(url);
    }
    // Handle design subdomain
    else if (domain === "design.cencori.com" || domain === "design.localhost") {
      const url = request.nextUrl.clone();
      url.pathname = `/design${url.pathname}`;
      rewriteUrl = url;
      response = NextResponse.rewrite(url);
    }
    // Handle scan subdomain
    else if (isScanSubdomain) {
      if (!isScanAuthPath) {
        const url = request.nextUrl.clone();
        // Point to the dedicated product app folder
        url.pathname = `/scan-app${url.pathname}`;
        rewriteUrl = url;
        response = NextResponse.rewrite(url);
      }
    }
    // Protect product-app from being accessed via main domain
    else if (pathname.startsWith("/scan-app")) {
      const url = request.nextUrl.clone();
      url.host =
        domain === "localhost"
          ? `scan.localhost:${hostname.split(":")[1] || ""}`.replace(/:$/, "")
          : "scan.cencori.com";
      url.pathname = pathname.replace(/^\/scan-app/, "") || "/";
      return NextResponse.redirect(url, 301);
    }
  }

  const hasSessionCookie = request.cookies
    .getAll()
    .some((cookie) =>
      isBetterAuthEnabled()
        ? cookie.name.endsWith("better-auth.session_token")
        : cookie.name.startsWith("sb-") && cookie.name.includes("auth-token"),
    );

  const shouldRefreshAuth = shouldRefreshAuthSession(
    pathname,
    isScanSubdomain,
    needsApiAccessCheck,
    isScanAuthPath,
    hasSessionCookie,
    isFile,
  );

  let userId: string | null = null;

  if (shouldRefreshAuth && isBetterAuthEnabled()) {
    // Better Auth (RFC-0001 cutover): read the session from this request's
    // cookies; when Better Auth extends it, forward the refreshed cookie.
    const { auth } = await import("@/lib/auth/better-auth");
    const result = await auth.api
      .getSession({ headers: request.headers, returnHeaders: true })
      .catch(() => null);
    userId = result?.response?.user?.id ?? null;
    for (const cookie of result?.headers?.getSetCookie() ?? []) {
      response.headers.append("set-cookie", cookie);
    }
  } else if (shouldRefreshAuth) {
    // 3. Supabase Auth Session Refresh (only on auth-sensitive routes)
    // Determine cookie domain for cross-subdomain auth
    const isProduction = domain.endsWith("cencori.com");
    const cookieDomain = isProduction ? ".cencori.com" : undefined;

    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = rewriteUrl
            ? NextResponse.rewrite(rewriteUrl)
            : NextResponse.next({ request });

          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, {
              ...options,
              domain: cookieDomain,
              sameSite: "lax",
              secure: isProduction,
              path: "/",
            }),
          );
        },
      },
    });

    const {
      data: { user },
    } = await getAuthUser(supabase);
    userId = user?.id ?? null;
  }

  // Protect pages here rather than in the client layout's useEffect. The old
  // guard shipped the whole protected page to the browser, then ran
  // getSession() and redirected — a race that mobile lost often enough that
  // signing in appeared to dump you straight back on /login.
  //
  // Org routes (`/{orgSlug}/…`) are deliberately absent: any non-reserved top
  // level segment looks like an org slug, so guarding them by path shape here
  // would redirect anonymous visitors off any marketing page missing from
  // RESERVED_ORG_SLUGS. They're guarded in app/(app)/[orgSlug]/layout.tsx,
  // where the segment is unambiguous.
  const isCanonicalConsolePage = isConsoleSubdomain && getConsoleSurface(pathname) !== null;
  if (
    !isFile &&
    !isScanSubdomain &&
    !userId &&
    (isProtectedPagePath(pathname) || isCanonicalConsolePage || (isStudioSubdomain && !isStudioPassThrough(pathname)))
  ) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    // Strip single-use OAuth residue (stale ?code=/token_hash) so a bounced
    // provider return can't poison the retry — the dead code would otherwise
    // be reused verbatim as the next `next` and fail again, nesting deeper
    // every round-trip. Legit query (invite tokens, etc.) is preserved.
    const returnTo = sanitizeAuthRedirectTarget(`${pathname}${request.nextUrl.search}`) ?? pathname;
    loginUrl.searchParams.set("redirect", returnTo);
    return applySecurityHeaders(NextResponse.redirect(loginUrl));
  }

  // Signed-in visitors should never see the sign-in / sign-up forms again.
  // This covers the developers-page flow (and any other entry point): clicking
  // "Log in" while a valid session exists — e.g. signed in in another tab —
  // lands straight on the dashboard (or the safe ?redirect= target) instead
  // of the login page. Expired sessions have userId === null, so they still
  // see the form as expected.
  if (!isFile && !isScanSubdomain && userId && isAuthPagePath(pathname)) {
    let destination = resolveSignedInDestination(
      sanitizeAuthRedirectTarget(request.nextUrl.searchParams.get("redirect")),
      request.nextUrl.origin,
      request.nextUrl.hostname,
    );
    if (isConsoleSubdomain && destination === "/dashboard") {
      destination = "/home";
    }
    // Studio's home is its root.
    if (isStudioSubdomain && destination === "/dashboard") {
      destination = "/";
    }
    const redirectUrl =
      /^https?:\/\//i.test(destination)
        ? new URL(destination)
        : new URL(destination, request.nextUrl.origin);
    return applySecurityHeaders(NextResponse.redirect(redirectUrl));
  }

  if (needsApiAccessCheck) {
    if (!userId) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      );
    }

    if (!supabaseServiceRoleKey) {
      console.error(
        "[Middleware] Missing SUPABASE_SERVICE_ROLE_KEY for protected API access checks",
      );
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Server misconfiguration" },
          { status: 503 },
        ),
      );
    }

    // After the cutover the access check reads the Brimble PostgREST, like
    // every other admin client (lib/supabaseAdmin.ts), not Supabase.
    const adminFetch = isBetterAuthEnabled()
      ? (await import("@/lib/data/postgrest-fetch")).postgrestFetch("service")
      : undefined;
    const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      ...(adminFetch ? { global: { fetch: adminFetch } } : {}),
    });

    const projectId = extractProjectId(pathname);
    if (projectId) {
      const access = await canAccessProject(adminClient, userId, projectId);
      if (!access.allowed) {
        return applySecurityHeaders(
          NextResponse.json(
            {
              error: access.status === 404 ? "Project not found" : "Forbidden",
            },
            { status: access.status || 403 },
          ),
        );
      }
    }

    const orgSlug = extractOrgSlug(pathname);
    if (orgSlug) {
      const access = await canAccessOrganization(adminClient, userId, orgSlug);
      if (!access.allowed) {
        return applySecurityHeaders(
          NextResponse.json(
            {
              error:
                access.status === 404 ? "Organization not found" : "Forbidden",
            },
            { status: access.status || 403 },
          ),
        );
      }
    }
  }

  // Track last-visited org for the / redirect on the next login. Only set on
  // non-redirect responses so /dashboard/{org}/* → /{org}/* compat doesn't
  // stamp a cookie on the redirect itself (the follow-up /{org}/* will).
  // Membership isn't verified here; the read side re-checks it.
  if (!isFile && response.status < 300) {
    const orgSlug = extractOrgSlugFromPath(pathname);
    if (orgSlug) {
      response.cookies.set({
        name: LAST_ORG_COOKIE,
        value: orgSlug,
        path: "/",
        maxAge: LAST_ORG_MAX_AGE,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      });
    }
  }

  // Apply security headers to all responses
  response = applySecurityHeaders(response);

  return response;
}

export const config = {
  matcher: [
    // All of /api for maintenance mode; isProxiedApiPath() picks the ones that
    // get the rest of the proxy.
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
