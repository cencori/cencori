import path from "node:path";
import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";
import vercelConfig from "./vercel.json";

// vercel.json stays the single source for the public /v1/* rewrites and the
// legacy redirects. Vercel applies it itself; anywhere else (`next start` on
// Brimble) Next has to apply it. Host-conditioned rules are skipped because
// proxy.ts already rewrites the pitch/design subdomains, and applying them
// twice would double the path prefix.
const onVercel = Boolean(process.env.VERCEL);
const portableRewrites = onVercel
  ? []
  : vercelConfig.rewrites
      .filter((rule) => !("has" in rule))
      .map(({ source, destination }) => ({ source, destination }));
const portableRedirects = onVercel ? [] : vercelConfig.redirects;

// admin.cencori.com and admin.localhost (lib/admin/routing.ts), with or without a port.
const adminHost = { type: "host" as const, value: "admin\\.(?:cencori\\.com|localhost)(?::\\d+)?" };
const consoleHost = { type: "host" as const, value: "console\\.(?:cencori\\.com|localhost)(?::\\d+)?" };

const nextConfig: NextConfig = {
  // Exercise local subdomains with the same host-based routing as production.
  allowedDevOrigins: ["console.localhost", "pitch.localhost", "studio.localhost", "**.sslip.io", "172-20-10-5.sslip.io", "studio.172-20-10-5.sslip.io"],
  // Building on a 4GB container: Next's forked tsc doesn't fit beside the
  // compile. The tree typechecks clean — verify with
  // `npm run typecheck` locally or in CI instead of during the build.
  typescript: {
    ignoreBuildErrors: true,
  },
  // Vercel functions run linux/x64. onnxruntime-node ships prebuilt binaries
  // for every platform (darwin/win32/arm64 ≈ 130MB) plus a 90MB browser
  // build (onnxruntime-web) that Node never loads — nft traces them into
  // every serverless function and blows the 250MB limit. Exclude the dead
  // weight; the linux/x64 binary stays in case embeddings run in-function.
  outputFileTracingExcludes: {
    '*': [
      './node_modules/onnxruntime-node/bin/napi-v3/darwin/**/*',
      './node_modules/onnxruntime-node/bin/napi-v3/win32/**/*',
      './node_modules/onnxruntime-node/bin/napi-v3/linux/arm64/**/*',
      './node_modules/onnxruntime-web/**/*',
      './node_modules/@huggingface/transformers/**/*',
      './node_modules/onnxruntime-common/**/*',
      './node_modules/onnxruntime-node/dist/**/*',
      './node_modules/sharp/**/*',
      './node_modules/@img/sharp-*/**/*',
    ],
  },
  // The invoice PDF reads its fonts and logo from disk at runtime.
  outputFileTracingIncludes: {
    '/api/billing/invoices/**': ['./lib/billing/invoice-assets/**/*'],
    // Copilot searches the docs to answer product questions.
    '/api/agent': ['./content/docs/**/*'],
  },
  // Transformers.js includes native ONNX binaries and runtime model loading.
  // Keep it out of Turbopack's module graph; API routes load it in Node only.
  //
  // The auth stack too: lib/auth/get-auth-user.ts reaches Better Auth, so
  // ~420 routes each bundled its ~850 modules (kysely alone is 248), and the
  // build needed >3GB of heap. Loaded from node_modules at runtime instead.
  serverExternalPackages: [
    "@huggingface/transformers", "onnxruntime-node", "ioredis",
    "better-auth", "@better-auth/core", "@better-auth/utils", "@better-auth/infra",
    "kysely", "pg", "jose", "libphonenumber-js", "@xmldom/xmldom",
    // Server SDKs imported across hundreds of routes.
    "openai", "@anthropic-ai/sdk", "@google/genai",
    "@supabase/supabase-js", "@supabase/ssr", "@supabase/auth-js", "@supabase/realtime-js",
    "@supabase/functions-js", "@supabase/storage-js", "@supabase/postgrest-js",
    // Measured 2026-11-06: each was bundled into 140-425 server entries.
    // puppeteer also pulled the whole TypeScript compiler in via cosmiconfig.
    "@upstash/redis", "bcryptjs", "@sendbyte/node", "@vercel/functions", "@google/generative-ai",
    "puppeteer", "tiktoken", "pdf-parse", "mammoth", "stripe", "resend", "@octokit/rest", "@octokit/app",
  ],
  experimental: {
    // Coding agents working here are told when the installed Next.js has a
    // published security advisory, and to upgrade.
    agentUpgrade: "security",
    // proxy.ts runs on every request, and Next.js keeps only the first 10 MB of a body that passes
    // through it (silently: the route gets a cut-off body). Tensor's model requests carry a whole
    // chat, images included, and are capped at 32 MB by their own route
    // (app/api/tensor/inference), which says so plainly; this lets them reach it whole.
    proxyClientMaxBodySize: "33mb",
    // Static generation forks one worker per CPU Node sees; in a container
    // that can be the host's cores, not the 2 we get, and each worker holds
    // its own copy of the app.
    cpus: 2,
    // Packages imported by name from their index: load only what is used.
    optimizePackageImports: ["lucide-react", "@hugeicons/core-free-icons", "@carbon/icons-react"],
    staleTimes: {
      dynamic: 300,
      static: 300,
    },
  },
  async rewrites() {
    return {
      // Like vercel.json rewrites, these run before filesystem routes.
      beforeFiles: portableRewrites,
      afterFiles: [
        // Legacy desktop API prefix. Rewritten (not redirected) so POST bodies
        // survive: old builds calling /api/basecode/* reach the same handlers
        // as /api/tensor/*.
        { source: "/api/basecode/:path*", destination: "/api/tensor/:path*" },
        // Serve the docs landing page directly so social crawlers receive the
        // introduction metadata without needing to follow a redirect.
        { source: "/docs", destination: "/docs/introduction" },
        // Most agents probe /llms.txt (llmstxt.org convention); our file lives at
        // /llm.txt. Serve the same content at /llms.txt with a 200 (a rewrite, not
        // a redirect, so fetchers that don't follow 3xx still get the guide).
        { source: "/llms.txt", destination: "/llm.txt" },
        { source: "/llms-full.txt", destination: "/llm.txt" },
        // Agents reading the docs look for it beside them too.
        { source: "/docs/llms.txt", destination: "/llm.txt" },
        { source: "/docs/llms-full.txt", destination: "/llm.txt" },
        { source: "/docs/llm.txt", destination: "/llm.txt" },
        // An agent's shareable link (the full-page widget chat).
        { source: "/talk/:token", destination: "/api/widget/share/:token" },
        // "View as Markdown" and agents fetch `<docs page>.md`. Rewrites run
        // before dynamic routes, so these win over app/docs/[[...slug]].
        { source: "/docs/:path+.md", destination: "/api/docs/markdown/:path+" },
      ],
      fallback: [],
    };
  },
  async redirects() {
    return [
      ...portableRedirects,
      // The console copilot was called Tensor at /tensor from 2026-12-04 to 2026-12-18; links and
      // bookmarks from then follow it back to /copilot.
      // Only Copilot's two pages: other /tensor/* paths (Tensor's own sign-in) are left alone.
      { source: "/tensor", has: [consoleHost], destination: "/copilot", permanent: false },
      { source: "/tensor/usage", has: [consoleHost], destination: "/copilot/usage", permanent: false },
      { source: "/:org/:project/tensor", destination: "/:org/:project/copilot", permanent: false },
      { source: "/:org/:project/tensor/usage", destination: "/:org/:project/copilot/usage", permanent: false },
      // Arcie was retired on 2026-11-29: agents are built with the Agents SDK on Agent Infrastructure.
      { source: "/arcie", destination: "/agents", permanent: true },
      { source: "/arcie/docs", destination: "/docs/agents-sdk/overview", permanent: true },
      { source: "/arcie/docs/:path*", destination: "/docs/agents-sdk/overview", permanent: true },
      // Tensor has a site of its own. The page that was here is gone; someone returning from a
      // checkout started in the desktop app (billing/checkout/route.ts) lands on its billing page.
      // Not on the admin host: admin.cencori.com/tensor is the internal panel's Tensor page
      // (proxy.ts rewrites it to /internal/tensor), and these run before the proxy does.
      {
        source: "/tensor",
        has: [{ type: "query", key: "billing_return" }],
        missing: [adminHost, consoleHost],
        destination: "https://www.tensorade.app/billing",
        permanent: false,
      },
      {
        source: "/tensor",
        missing: [adminHost, consoleHost],
        destination: "https://www.tensorade.app",
        permanent: true,
      },
      {
        source: "/blog/computing-infrastructure-global-ai-runs-on",
        destination: "/thesis",
        permanent: true,
      },
      // Duplicate of energy-efficient-inference-infrastructure, removed 2026-11-06.
      {
        source: "/:prefix(blog|newsroom)/energy-efficient-inference-infrastructure-for-africa",
        destination: "/newsroom/energy-efficient-inference-infrastructure",
        permanent: true,
      },
      // The July 2026 launch entry became the partnership post; old shared links follow it.
      {
        source: "/:prefix(blog|newsroom|changelog)/spitch-on-cencori",
        destination: "/newsroom/cencori-spitch-partnership",
        permanent: true,
      },
      // End-user billing was relaunched as Revenue on 2026-11-25.
      {
        source: "/:prefix(blog|newsroom)/end-user-billing",
        destination: "/newsroom/introducing-revenue",
        permanent: true,
      },
      // Blog hub moved to /newsroom.
      {
        source: "/blog",
        destination: "/newsroom",
        permanent: true,
      },
      {
        source: "/blog/:path*",
        destination: "/newsroom/:path*",
        permanent: true,
      },
      // Press coverage is the "In the news" list on the About page.
      {
        source: "/press",
        destination: "/about#press",
        permanent: false,
      },
      // Model catalog lives on one surface now.
      {
        source: "/models",
        destination: "/ai-gateway/models",
        permanent: true,
      },
      // Basecode → Tensor product rename. Old desktop builds and bookmarks
      // still hit /basecode/*; send them to the matching /tensor/* route
      // (query strings, including the sign-in params, are preserved).
      {
        source: "/basecode/:path*",
        destination: "/tensor/:path*",
        permanent: true,
      },
      {
        source: "/ai/models",
        destination: "/ai-gateway/models",
        permanent: true,
      },
      // Gateway security is now opt-in PII protection only (2026-10-24):
      // content filtering, prompt-injection checks, the incidents page, and
      // governance were retired.
      ...[
        "content-filtering",
        "prompt-injection",
        "incidents",
      ].map((slug) => ({
        source: `/docs/security/${slug}`,
        destination: "/docs/security/pii-detection",
        permanent: true,
      })),
      {
        source: "/docs/security/governance",
        destination: "/docs/platform/audit-logs",
        permanent: true,
      },
      {
        source: "/docs/platform/ai-gateway/semantic-caching",
        destination: "/docs/platform/ai-gateway/caching",
        permanent: true,
      },
      // Custom providers retired from the dashboard (2026-10-24).
      ...[
        "/docs/platform/ai-gateway/custom-providers",
        "/docs/guides/custom-providers",
        "/docs/api/custom-providers",
      ].map((source) => ({ source, destination: "/docs/platform/byok", permanent: true })),
    ];
  },
  // Configure images to allow all local paths (Next.js 16 requirement)
  images: {
    localPatterns: [
      {
        pathname: "/**",
      },
    ],
  },
  // Security and caching headers
  async headers() {
    // Security headers to apply to all routes
    const securityHeaders = [
      {
        key: "X-Content-Type-Options",
        value: "nosniff",
      },
      {
        key: "X-Frame-Options",
        value: "DENY",
      },
      {
        key: "X-XSS-Protection",
        value: "1; mode=block",
      },
      {
        key: "Referrer-Policy",
        value: "strict-origin-when-cross-origin",
      },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=()",
      },
    ];

    return [
      {
        // Apply security headers to ALL routes except the website widget
        // frame, which is built to be framed: its route sends its own
        // frame-ancestors allowlist instead of X-Frame-Options: DENY.
        source: "/:path((?!api/widget/frame/).*)",
        headers: securityHeaders,
      },
      {
        source: "/api/widget/frame/:path*",
        headers: securityHeaders.filter((header) => header.key !== "X-Frame-Options"),
      },
      {
        // The widget scripts change with releases; keep caches short.
        source: "/(widget|widget-frame).js",
        headers: [
          ...securityHeaders,
          { key: "Cache-Control", value: "public, max-age=300" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        // Cache OG image for 1 year (immutable since we version via filename)
        source: "/og-image.(jpg|png)",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Cache all static images for 1 year
        source: "/:all*.(jpg|jpeg|png|gif|webp|svg|ico)",
        headers: [
          ...securityHeaders,
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Uploaded files (app/api/files) also end in .jpg/.webp, but they are
        // looked up per request; the rule above would pin even a 404 for a year.
        source: "/api/files/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400",
          },
        ],
      },
    ];
  },
};

// Brimble builds in a fresh container, so webpack's persistent cache is never
// reused there; it only holds gigabytes of buffers in memory while building.
const brimbleBuild = Boolean(process.env.BRIMBLE_BUILD || process.env.CI);
// `shiki` resolves to lib/shiki-lite.ts: the full package compiles ~300
// grammars into the build; we ship the ~25 our pages use.
const shikiLite = path.join(process.cwd(), "lib/shiki-lite.ts");
nextConfig.turbopack = { resolveAlias: { shiki: "./lib/shiki-lite.ts" } };
nextConfig.webpack = (config, { dev }) => {
  config.resolve.alias = { ...config.resolve.alias, shiki$: shikiLite };
  if (brimbleBuild && !dev) config.cache = false;
  return config;
};

const withMDX = createMDX();

export default withMDX(nextConfig);
