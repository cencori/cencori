/**
 * Cencori for Tensor Desktop.
 *
 * Tensor is a product built on Cencori, so it is one customer with one project and one key —
 * the same shape as anything else built on the platform. That key is a secret and cannot ship
 * inside a desktop app, where anyone could read it out of the bundle, so it stays here and the app
 * never sees it. The desktop authenticates as the signed-in user, exactly as it already does for
 * auth, billing, data and profile; this is the last call that was reaching the gateway directly.
 *
 * What it replaced: sign-in minted a Cencori key per user and bound it to whichever project that
 * account happened to create first. Every Tensor user was a separate Cencori customer, and their
 * usage was logged in a project they never chose and were never told about.
 *
 * The plan check has to happen here. It used to be the gateway's, which recognised a Tensor key
 * by `client_app` and called the entitlement function itself. A product key carries no such mark,
 * so without this a user could spend past their Tensor plan on the product's credits.
 *
 * One catch-all rather than a file per path, because every one of them does the same four things:
 * authenticate the user, check what they may spend, forward under the product key, stream back.
 */

import { keepImagesWithinBudget } from "@/lib/tensor-image-budget";
import { NextRequest, NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { authenticateTensorInferenceRequest } from "@/lib/tensor-cloud-tasks";
import { noStoreHeaders } from "@/lib/tensor-auth";
import {
  countTensorHelperCall,
  getCachedTensorAccess,
  setCachedTensorAccess,
} from "@/lib/config-cache";
import { HELPER_DAILY_LIMIT, helperBody } from "@/lib/tensor-helpers";
import { warmTensorGateway } from "@/lib/gateway/tensor-warm";
import { TENSOR_MODEL_POLICY_HEADER, TENSOR_TURN_HEADER, TENSOR_USER_HEADER, turnKeyOf } from "@/lib/tensor-entitlement";
import { tensorObservabilityHeaders } from "@/lib/tensor-observability";
import {
    buildServerTiming,
    PROXY_AUTH_MS_HEADER,
    PROXY_LEASE_MS_HEADER,
    PROXY_STARTED_AT_HEADER,
} from "@/lib/gateway/performance";

/**
 * Where the gateway is. Unset (production), it is this same deployment, so the gateway's handler
 * is called in-process: going out to api.cencori.com only to land back on this app cost a second
 * TLS hop, edge routing and a second function invocation (with its own cold start) per call. Set
 * it to reach a different gateway over HTTP, e.g. local development against staging.
 */
function remoteGatewayBase(): string | null {
  return process.env.BASECODE_GATEWAY_URL?.trim().replace(/\/+$/, "") || null;
}

type GatewayHandler = (req: NextRequest) => Promise<Response>;

/**
 * What Tensor may reach, and what it costs.
 *
 * An allowlist rather than a blind forward: this route holds the product's key, so anything it
 * will pass through is something any signed-in user can spend that key on. `generates` is what
 * decides whether the plan is checked — listing models costs nothing, and gating it would leave a
 * user at their limit unable to see which models exist, which reads as the app being broken rather
 * than as a limit being reached.
 */
const ROUTES: Record<
  string,
  {
    generates: boolean;
    methods: string[];
    handler: () => Promise<GatewayHandler>;
    /** A tighter body limit than a turn's, for a route that has no business carrying much. */
    maxBodyBytes?: number;
    /** The gateway path it forwards to, when that is not its own name. */
    upstreamPath?: string;
    /** In this server, the route's real path, when the gateway serves it elsewhere than /api/v1/<name>: its billing rules know it by that path. */
    inProcessPath?: string;
    /**
     * The route's own errors reach the user as it wrote them. The web tools' errors say what
     * went wrong with the search or page ("couldn't open that URL", a rate limit and when to retry),
     * which the agent can act on; the model routes' errors are internal, so they are replaced.
     */
    ownErrors?: boolean;
  }
> = {
  "chat/completions": {
    generates: true,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/chat/completions/route")).POST,
  },
  // Jev decisions the app makes about a turn (which model takes it), not a turn of its own: it is
  // not checked against the plan and never spends a task. A call is one short prompt and a few
  // questions, a fraction of a cent of input at most, and the limit below keeps it that way.
  judgments: {
    generates: false,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/judgments/route")).POST,
    maxBodyBytes: 64 * 1024,
  },
  // Small calls the app makes around a task rather than in one: the prompt it suggests next, the
  // task's title. There is no reservation between turns, so the plan check would refuse every one.
  // Instead the call is held to one cheap model, a short answer and a daily count (see
  // `helperBody`), which keeps it to a fraction of a cent and never spends a task.
  helpers: {
    generates: false,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/chat/completions/route")).POST,
    maxBodyBytes: 24 * 1024,
    upstreamPath: "chat/completions",
  },
  models: {
    generates: false,
    methods: ["GET"],
    handler: async () => (await import("@/app/api/v1/models/route")).GET,
  },
  responses: {
    generates: true,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/responses/route")).POST,
  },
  // Pictures Tensor makes for what it builds (a flyer, a banner), during a turn: billed like the turn.
  "images/generations": {
    generates: true,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/ai/images/generate/route")).POST,
    maxBodyBytes: 64 * 1024,
    inProcessPath: "/api/ai/images/generate",
  },
  // The agent's web tools, during a turn: checked against the plan and billed like the turn. Sign-in
  // stopped issuing each user a key of their own, so the app reaches them here, as the signed-in user.
  "web/search": {
    generates: true,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/web/search/route")).POST,
    maxBodyBytes: 64 * 1024,
    ownErrors: true,
  },
  "web/fetch": {
    generates: true,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/web/fetch/route")).POST,
    maxBodyBytes: 64 * 1024,
    ownErrors: true,
  },
  "web/extract": {
    generates: true,
    methods: ["POST"],
    handler: async () => (await import("@/app/api/v1/web/extract/route")).POST,
    maxBodyBytes: 64 * 1024,
    ownErrors: true,
  },
};


/** The product's own Cencori key. Server-only: it is never sent to a client. */
const PRODUCT_KEY = process.env.BASECODE_GATEWAY_API_KEY?.trim();

/** Images no longer carry a gateway byte budget, so this bounds the turn instead. Generous, not
  unbounded: the proxy buffers the request to inject the caller, and a serverless function cannot
  accept an arbitrary body. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** Said when a chat has grown past what one request to the model can carry. */
const CHAT_WINDOW_FULL = "Chat window limit reached, start a new task to continue.";

/**
 * A rejection that means the conversation is too big for the model: too many tokens for its
 * context, or a body too large for the provider (or one that arrived cut short). Retrying the same
 * chat cannot help; a new task can.
 */
function isChatWindowFull(status: number, raw: string): boolean {
  if (status === 413) return true;
  return /context_length_exceeded|context[ _-]?window|maximum context length|prompt is too long|too many (input )?tokens|exceeds the maximum number of tokens|request_too_large|payload too large|invalid_json/i.test(raw);
}

function json(body: unknown, status: number) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

async function forward(req: NextRequest, path: string[]): Promise<Response> {
  if (path.join("/") === "warm" && req.method === "POST") return warm(req);
  const route = ROUTES[path.join("/")];
  if (!route || !route.methods.includes(req.method)) {
    return json({ error: "Not found", code: "unknown_route" }, 404);
  }

  const authStartedAt = Date.now();
  const handlerStartedAt = authStartedAt;
  // A signed-in user, or a cloud task's sandbox acting for one (lib/tensor-cloud-tasks.ts).
  const session = await authenticateTensorInferenceRequest(req.headers.get("authorization"));
  const authMs = Date.now() - authStartedAt;
  if (!session) {
    return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  }

  if (!PRODUCT_KEY) {
    // Configuration, not the user's problem — say so rather than blaming their session.
    console.error("[TensorInference] BASECODE_GATEWAY_API_KEY is not configured");
    return json(
      { error: "Tensor inference is not configured.", code: "gateway_unconfigured" },
      503,
    );
  }

  let body: string | undefined;
  if (req.method === "POST") {
    body = await req.text();
    if (body.length > (route.maxBodyBytes ?? MAX_BODY_BYTES)) {
      // A chat sends its whole history every turn: past this, it cannot go on.
      return json({ error: { message: CHAT_WINDOW_FULL, code: "tensor_chat_window_full" } }, 413);
    }
  }

  if (route === ROUTES.helpers) {
    const rewritten = helperBody(body ?? "", session.user.id);
    if (!rewritten) {
      return json({ error: "The helper request is invalid.", code: "tensor_helper_invalid" }, 400);
    }
    body = rewritten;
    // An uncounted call (no Redis) goes through: it is already capped in model, size and length.
    const count = await countTensorHelperCall(session.user.id);
    if (count !== null && count > HELPER_DAILY_LIMIT) {
      return json(
        { error: "Tensor's suggestions are paused until tomorrow.", code: "tensor_helper_limit" },
        429,
      );
    }
  }

  // The lease RPC is the single biggest pre-dispatch cost on this path
  // (0.8–1.7s observed). It stays serial — spend must be verified before the
  // upstream call exists — but it only re-confirms the reservation the turn
  // already holds, and an agent turn makes many calls under one reservation.
  // An allowed answer is cached briefly per user (cleared when the turn
  // finishes); denials always go to the database. Its duration is measured,
  // forwarded to the gateway log, and reported as a Server-Timing span.
  let leaseMs: number | null = null;
  let leaseCached = false;
  let tensorTurn: { modelPolicy: string; userId: string; turnKey: string | null } | null = null;
  if (route.generates) {
    const leaseStartedAt = Date.now();
    // The turn this call is part of, when the caller said which (a chat's own route does): checked
    // against that turn, never the cache, which knows only the person's newest.
    const turnKey = turnKeyOf(req.headers.get(TENSOR_TURN_HEADER));
    let access: unknown = turnKey ? null : await getCachedTensorAccess(session.user.id);
    let accessError: unknown = null;
    leaseCached = access !== null;
    if (!leaseCached) {
      ({ data: access, error: accessError } = await session.admin.rpc(
        "basecode_gateway_access",
        turnKey ? { p_user_id: session.user.id, p_turn_key: turnKey } : { p_user_id: session.user.id },
      ));
    }
    leaseMs = Date.now() - leaseStartedAt;
    if (accessError) {
      console.error("[TensorInference] entitlement lookup failed", accessError);
      return json(
        {
          error: "Tensor could not verify this turn. Try again shortly.",
          code: "usage_unavailable",
        },
        503,
      );
    }
    const entitlement = access as {
      allowed?: boolean;
      model_policy?: string;
      reason?: string;
      reset_at?: string;
    } | null;
    if (!entitlement?.allowed) {
      const taskCapped = entitlement?.reason === "task_cost_limit";
      return json(
        {
          // A task that has reached its own ceiling is a different thing to tell someone than a
          // plan that is used up: the first is over and the next message starts another, the
          // second waits for the allowance to come back. The agent runtime ends the turn on either
          // and shows this text, adding when the allowance resets if a reset_at is given; a task's
          // own ceiling has no reset, so none is given for it.
          error: taskCapped
            ? "This task reached its limit on your plan, so Tensor stopped here. Send another message to carry on as a new task"
            : "Usage exhausted: you have used your plan's allowance for now",
          code: entitlement?.reason ?? "usage_limited",
          reset_at: taskCapped ? null : (entitlement?.reset_at ?? null),
        },
        entitlement?.reason === "concurrency_limit" ? 409 : 429,
      );
    }
    tensorTurn = { modelPolicy: entitlement.model_policy ?? "", userId: session.user.id, turnKey };
    if (!leaseCached && !turnKey) void setCachedTensorAccess(session.user.id, entitlement);

    // Every turn is attributed to the person who ran it. The gateway reads `user` as the end user,
    // so one product key still tells the project's owner which of their users spent what.
    if (body) {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        // A chat's photos, from every turn, are all sent again each turn: the oldest give way.
        const omitted = keepImagesWithinBudget(parsed);
        if (omitted > 0) console.info(`[Tensor proxy] Left ${omitted} older image(s) out of a request for user ${session.user.id}`);
        body = JSON.stringify({ ...parsed, user: session.user.id });
      } catch {
        // Unparseable bodies are the gateway's to reject, with its own error rather than ours.
      }
    }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${PRODUCT_KEY}`,
    "Content-Type": "application/json",
    "X-Cencori-User-IP": req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "",
    [PROXY_AUTH_MS_HEADER]: String(authMs),
    [PROXY_STARTED_AT_HEADER]: String(handlerStartedAt),
    ...(leaseMs !== null ? { [PROXY_LEASE_MS_HEADER]: String(leaseMs) } : {}),
    // Who, which conversation, and where from, for the product project's Observability.
    ...tensorObservabilityHeaders({
      userId: session.user.id,
      taskId: session.taskId,
      route: path.join("/"),
      incoming: req.headers,
    }),
    // Whose task this is. One product key carries every user's calls, so without this the gateway
    // cannot record what the call cost against the task that made it. Built here from the verified
    // session and never copied from the incoming request.
    ...(tensorTurn
      ? {
          [TENSOR_USER_HEADER]: tensorTurn.userId,
          [TENSOR_MODEL_POLICY_HEADER]: tensorTurn.modelPolicy,
          ...(tensorTurn.turnKey ? { [TENSOR_TURN_HEADER]: tensorTurn.turnKey } : {}),
        }
      : {}),
  };
  const upstreamPath = route.upstreamPath ?? path.join("/");
  const remote = remoteGatewayBase();
  let upstream: Response;
  if (remote) {
    upstream = await fetch(`${remote}/${upstreamPath}`, {
      method: req.method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
  } else {
    // In-process: the gateway sees the caller's own address and geo headers (over HTTP it saw this
    // function's egress), and the caller's disconnect reaches the provider call through `signal`.
    for (const name of ["x-forwarded-for", "x-real-ip", "x-vercel-ip-country", "x-vercel-ip-country-region", "x-vercel-ip-city"]) {
      const value = req.headers.get(name);
      if (value) headers[name] = value;
    }
    const gatewayRequest = new NextRequest(`${new URL(req.url).origin}${route.inProcessPath ?? `/api/v1/${upstreamPath}`}`, {
      method: req.method,
      headers,
      signal: req.signal,
      ...(body === undefined ? {} : { body }),
    });
    upstream = await (await route.handler())(gatewayRequest);
  }

  // Errors reach Tensor users verbatim, so only Tensor's own refusals (plan
  // limits, concurrency — codes `basecode_*`, written for users) pass through.
  // Anything else is an internal gateway matter (billing, keys, provider
  // config, outages): log it and give the user a plain, retryable message.
  if (!upstream.ok) {
    const raw = await upstream.text().catch(() => "");
    let code = "";
    try {
      const parsed = JSON.parse(raw) as { code?: unknown; error?: { code?: unknown } };
      code = String(parsed.code ?? parsed.error?.code ?? "");
    } catch {
      // Not JSON: treat as internal.
    }
    if (code.startsWith("basecode_") || code.startsWith("tensor_") || (route.ownErrors && upstream.status !== 401 && upstream.status !== 403)) {
      return new NextResponse(raw, {
        status: upstream.status,
        headers: { "Cache-Control": "no-store", "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
      });
    }
    console.error(`[Tensor proxy] Gateway ${upstream.status} for user ${session.user.id}: ${raw.slice(0, 500)}`);
    // A request the gateway rejected (4xx) is rejected the same way every time it is sent. Reported
    // as a retryable 503 it was resent five times over about two and a half minutes before the task
    // failed anyway, so it keeps its client-error status and fails at once. Rate limits (429) and
    // the gateway's own failures (5xx) are worth retrying and say so.
    const rejected = upstream.status >= 400 && upstream.status < 500 && upstream.status !== 429;
    if (rejected && isChatWindowFull(upstream.status, raw)) {
      return NextResponse.json(
        { error: { message: CHAT_WINDOW_FULL, code: "tensor_chat_window_full" } },
        { status: 413, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      {
        error: rejected
          ? {
              // TEMPORARY (2026-12-19): the gateway's own status and words, to find why every answer was refused. Take out once found.
              message: `Tensor couldn't send this request to the model. Starting a new task usually clears it. [gateway ${upstream.status}: ${raw.replace(/\s+/g, " ").slice(0, 300)}]`,
              code: "tensor_request_rejected",
            }
          : {
              message: "Tensor couldn't reach the model just now. Please try again in a moment.",
              code: "tensor_upstream_unavailable",
            },
      },
      { status: rejected ? 400 : 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  // The body is handed back as it arrives rather than read to completion: these are streaming
  // endpoints, and buffering here would put the whole answer's generation time back in front of
  // the first token — the exact problem the streaming work removed, and the cost this extra hop is
  // otherwise most likely to reintroduce.
  const serverTiming = buildServerTiming([
    { name: 'tensor_auth', durMs: authMs },
    { name: leaseCached ? 'tensor_lease_cached' : 'tensor_lease', durMs: leaseMs },
  ]);
  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      // Proxies that buffer would defeat the streaming above.
      "X-Accel-Buffering": "no",
      ...(serverTiming ? { "Server-Timing": serverTiming } : {}),
    },
  });
}

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, context: RouteContext): Promise<Response> {
  return forward(req, (await context.params).path);
}

export async function POST(req: NextRequest, context: RouteContext): Promise<Response> {
  return forward(req, (await context.params).path);
}

/**
 * Readies the gateway while the user is still typing (see `warmTensorGateway`). Signed-in users
 * only; it calls no model and spends nothing, so it needs no lease. Answered at once, with the
 * lookups finishing after the response so the app never waits on them.
 */
async function warm(req: NextRequest): Promise<Response> {
  const session = await authenticateTensorDataRequest(req.headers.get("authorization"));
  if (!session) {
    return json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, 401);
  }
  let model: string | null = null;
  try {
    const body = (await req.json()) as { model?: unknown };
    model = typeof body.model === "string" && body.model.length <= 160 ? body.model : null;
  } catch {
    // No body is fine: the project config still warms.
  }
  waitUntil(warmTensorGateway(session.user.id, model));
  return new Response(null, { status: 204, headers: noStoreHeaders() });
}
