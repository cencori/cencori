import { createHmac, timingSafeEqual } from "node:crypto";
import pg from "pg";

/**
 * Real time across a person's devices. The database announces every change to their
 * conversations on `tensor_live` (database/brimble/7900_tensor_live.sql); this server holds one
 * connection listening for it and passes each to that person's open devices (the live route,
 * app/api/tensor/live/route.ts), which read the conversation again. Only ids travel.
 *
 * Each server listens for itself, so it does not matter how many are running.
 */

export type LiveEvent = { chat: string; kind: "message" | "chat"; op: string };
type Listener = (event: LiveEvent) => void;

const listeners = new Map<string, Set<Listener>>();
let client: pg.Client | null = null;
let starting: Promise<void> | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let failures = 0;

function connectionString(): string | null {
  return process.env.TENSOR_LIVE_DATABASE_URL || process.env.BETTER_AUTH_DATABASE_URL || null;
}

function deliver(payload: string | undefined): void {
  if (!payload) return;
  let parsed: { user?: unknown; chat?: unknown; kind?: unknown; op?: unknown };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch {
    return;
  }
  if (typeof parsed.user !== "string" || typeof parsed.chat !== "string") return;
  const own = listeners.get(parsed.user);
  if (!own?.size) return;
  const event: LiveEvent = { chat: parsed.chat, kind: parsed.kind === "chat" ? "chat" : "message", op: typeof parsed.op === "string" ? parsed.op : "update" };
  for (const listener of own) {
    try {
      listener(event);
    } catch {
      // One device's stream failing is its own business.
    }
  }
}

function again(): void {
  client = null;
  starting = null;
  if (retry || listeners.size === 0) return;
  // Back off up to half a minute; the devices fall back on looking now and then meanwhile.
  const wait = Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));
  failures += 1;
  retry = setTimeout(() => {
    retry = null;
    void listen();
  }, wait);
}

function listen(): Promise<void> {
  if (client) return Promise.resolve();
  if (starting) return starting;
  const url = connectionString();
  if (!url) return Promise.resolve();
  starting = (async () => {
    const made = new pg.Client({ connectionString: url, application_name: "cencori-tensor-live", keepAlive: true });
    made.on("notification", (message) => {
      if (message.channel === "tensor_live") deliver(message.payload);
    });
    made.on("error", (error) => {
      console.error("[Tensor Live] The listening connection failed", error.message);
      made.end().catch(() => {});
      if (client === made) again();
    });
    made.on("end", () => {
      if (client === made) again();
    });
    try {
      await made.connect();
      await made.query("listen tensor_live");
      client = made;
      failures = 0;
    } catch (error) {
      console.error("[Tensor Live] Could not listen", error instanceof Error ? error.message : error);
      made.end().catch(() => {});
      again();
    } finally {
      starting = null;
    }
  })();
  return starting;
}

/** Passes this person's changes to `listener` until the returned function is called. */
export function subscribe(userId: string, listener: Listener): () => void {
  let own = listeners.get(userId);
  if (!own) {
    own = new Set();
    listeners.set(userId, own);
  }
  own.add(listener);
  void listen();
  return () => {
    const set = listeners.get(userId);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) listeners.delete(userId);
  };
}

/** Whether this server is listening now (for the stream's first line). */
export function listening(): boolean {
  return client !== null;
}

/* ---------------------------------------------------------------------------
   Tickets: a browser cannot send its session with an EventSource, and the web's session cookie is
   tensorade.app's own. So the web asks for a ticket (with the session, server to server) and the
   browser opens the stream with it, straight to Cencori: nothing long-lived runs on the web's host.
   A ticket names one person and opens a stream for a minute; it is no use for anything else.
   --------------------------------------------------------------------------- */

const TICKET_TTL_SECONDS = 60;

/** What a ticket is for: each has its own key, so one opens nothing the other does. */
export type TicketUse = "tensor-live-ticket" | "tensor-upload-ticket";

function ticketKey(use: TicketUse): Buffer | null {
  const secret = process.env.TENSOR_CLOUD_TASK_TOKEN_SECRET;
  if (!secret || secret.length < 32) return null;
  // Its own key, derived under a label: a ticket opens nothing a task token does.
  return createHmac("sha256", secret).update(use).digest();
}

export function signTicket(userId: string, use: TicketUse, seconds = TICKET_TTL_SECONDS): string | null {
  const key = ticketKey(use);
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify({ u: userId, e: Math.floor(Date.now() / 1000) + seconds })).toString("base64url");
  const signature = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

/** The person a ticket names, if it is genuine, current and for this use. */
export function readTicket(ticket: string, use: TicketUse): string | null {
  const key = ticketKey(use);
  if (!key || ticket.length > 512) return null;
  const [payload, signature] = ticket.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", key).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; e?: unknown };
    if (typeof claims.u !== "string" || typeof claims.e !== "number") return null;
    if (claims.e < Date.now() / 1000) return null;
    return claims.u;
  } catch {
    return null;
  }
}

export const signLiveTicket = (userId: string) => signTicket(userId, "tensor-live-ticket");
export const readLiveTicket = (ticket: string) => readTicket(ticket, "tensor-live-ticket");
