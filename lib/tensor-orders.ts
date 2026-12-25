import type { SupabaseClient } from "@supabase/supabase-js";
import { orderMap, type OrderMap, type Spot } from "@/lib/tensor-order-map";

/*
 * Orders placed through a connected shop, followed until they are over
 * (database/brimble/9790_tensor_orders.sql). An order starts being followed the moment the shop
 * says it was paid for, whichever way they were talking (the app or WhatsApp). Once a minute the
 * shop is asked where it is; the card in the chat reads what we know, and Tensor texts them, in its
 * own words, when it sets off, when the rider is at their door, and if it is cancelled.
 *
 * Chowdeck names its order states nowhere in its documentation, so a state is read by its words
 * (stateOf), one we do not know changes nothing, and each new one is logged to be learned from.
 */

const ORDERS = "tensor_orders";
const EVERY_MS = 55_000;
const PER_SWEEP = 40;
/** Followed at most this long, and given up on after this many looks that failed in a row. */
const FOLLOW_MS = 4 * 60 * 60_000;
const FAILURES_MAX = 12;

/** The shops whose orders can be followed: which action pays, which says where an order is and what is in the basket, and whether it counts in kobo. */
const SHOPS: Record<string, { pays: string; status: string; basket: string; minor: boolean }> = {
  chowdeck: { pays: "confirm_checkout", status: "get_order_status", basket: "get_cart", minor: true },
};

export const ORDER_STATES = ["received", "preparing", "on_way", "arrived", "delivered", "cancelled"] as const;
export type OrderState = (typeof ORDER_STATES)[number];
export type OrderRow = {
  id: string;
  user_id: string;
  chat_id: string;
  connection_id: string;
  order_id: string;
  app: string;
  place: string | null;
  state: OrderState;
  since: string;
  pin: string | null;
  map: OrderMap | null;
  failures: number;
  checked_at: string;
  created_at: string;
  ended_at: string | null;
};

/** Whether orders from this shop can be followed. */
export function followable(slug: string): boolean {
  return slug in SHOPS;
}

/** Whether this changes what is in a basket (create_cart, add_to_cart), to be shown to them next. */
export function changesBasket(slug: string, action: string, method: string): boolean {
  return Boolean(SHOPS[slug]) && method !== "GET" && /cart|basket/i.test(action) && !/delete|clear|empty|abandon/i.test(action);
}

/** The shop's own reading of a basket, and how it counts money. */
export function basketShop(slug: string): { basket: string; minor: boolean } | null {
  return SHOPS[slug] ?? null;
}

/** Whether this looks at how to pay, or starts to: not before they have seen the basket. */
export function looksAtPaying(action: string): boolean {
  return /payment|checkout|wallet|top_?up/i.test(action);
}

/** Whether this action places an order that can be followed. */
export function placesOrder(slug: string, action: string): boolean {
  return SHOPS[slug]?.pays === action;
}

/* ---------------------------------------------------------------------------
   What a shop's answer says, whatever its shape
   --------------------------------------------------------------------------- */

type Row = Record<string, unknown>;

/** An answer that came as JSON text is read as what it holds. */
function opened(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Every object in an answer, the outermost first. */
function* objects(value: unknown): Generator<Row> {
  let level: unknown[] = [opened(value)];
  for (let depth = 0; depth < 7 && level.length; depth += 1) {
    const next: unknown[] = [];
    for (const one of level) {
      if (!one || typeof one !== "object") continue;
      if (!Array.isArray(one)) yield one as Row;
      next.push(...Object.values(one).map(opened));
    }
    level = next;
  }
}

const plain = (value: unknown): string => (typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? String(value).trim() : "");

/** The new order's id in the shop's answer to paying. */
export function orderIdIn(data: unknown): string | null {
  for (const row of objects(data)) {
    const id = plain(row.order_id ?? row.orderId ?? (row.order as Row | undefined)?.id);
    if (id && id.length <= 100 && !/\s/.test(id)) return id;
  }
  // Not called an order's: the thing that has an id and a reference or a state of its own.
  for (const row of objects(data)) {
    const id = plain(row.id);
    const state = plain(row.status ?? row.state);
    if (id && id.length <= 100 && !/\s/.test(id) && (plain(row.reference ?? row.order_reference) || (state && stateOf(state)))) return id;
  }
  return null;
}

/** The state a shop's word for it means, or null for one we do not know. */
export function stateOf(said: string): OrderState | null {
  const word = said.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^order_|_$/g, "");
  if (/cancel|reject|declin|refund|expired|fail/.test(word)) return "cancelled";
  // At the shop, waiting for the food: not at their door.
  if (/(arriv|wait|at)[a-z_]*(vendor|restaurant|store|shop|pickup|merchant)|ready|await/.test(word)) return "preparing";
  if (/arriving/.test(word)) return "on_way";
  if (/arriv|at_(the_)?(customer|door|gate|dropoff|destination)|outside/.test(word)) return "arrived";
  if (/out_for|picked|pick_up|on_(the|its|his|her)?_?way|transit|en_?route|dispatch|delivering|in_delivery/.test(word)) return "on_way";
  if (/deliver(ed|y_complete)|complete|fulfilled/.test(word)) return "delivered";
  if (/prepar|cook|accept|process|kitchen|assign|confirmed/.test(word)) return "preparing";
  if (/received|placed|pending|created|paid|new/.test(word)) return "received";
  return null;
}

/** Where an order is, from the shop's answer: its own word, what it means, and the rider's code. */
export function readStatus(data: unknown): { said: string; state: OrderState | null; pin: string | null } {
  let said = "";
  let pin: string | null = null;
  for (const row of objects(data)) {
    for (const [key, value] of Object.entries(row)) {
      const text = plain(value);
      if (!text) continue;
      // The answer's own "success" is about the question, not the order.
      if (!said && /^(order_?)?(status|state)$/i.test(key) && !/^(success|failed|ok|error|true|false)$/i.test(text)) said = text.slice(0, 60);
      if (!pin && /(^|_)pin($|_)|pin$|delivery_?code/i.test(key) && /^\d{3,8}$/.test(text)) pin = text;
    }
  }
  return { said, state: said ? stateOf(said) : null, pin };
}

/* ---------------------------------------------------------------------------
   Where the shop and their address are
   --------------------------------------------------------------------------- */

/** A place an app answered with: what it is, its id, and where. Kept with the message (foundSpots). */
export type FoundSpot = Spot & { label: string | null; id: string | null; address: boolean };

const SPOTS_MAX = 20;

/** The places in an app's answer. `address`: it came from asking about their addresses. */
export function foundSpots(action: string, data: unknown): FoundSpot[] {
  const out: FoundSpot[] = [];
  const number = (value: unknown) => {
    const text = plain(value);
    return text && Number.isFinite(Number(text)) ? Number(text) : null;
  };
  const walk = (raw: unknown, depth: number, label: string | null, id: string | null) => {
    const value = opened(raw);
    if (out.length >= SPOTS_MAX || depth > 7 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach((one) => walk(one, depth + 1, label, id));
    const row = value as Row;
    const named = plain(row.name ?? row.pretty_name ?? row.title ?? row.address).slice(0, 80) || label;
    const known = plain(row.id ?? row.address_id ?? row.vendor_id).slice(0, 100) || id;
    const lat = number(row.latitude ?? row.lat);
    const lng = number(row.longitude ?? row.lng ?? row.lon ?? row.long);
    if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) out.push({ lat, lng, label: named, id: known, address: /address/i.test(action) });
    for (const one of Object.values(row)) walk(one, depth + 1, named, known);
  };
  walk(data, 0, null, null);
  return out;
}

const bare = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The two ends of an order's map, from the places this chat has come across (newest last): the shop
 * by its name, their address by the one the order was made for, or the only one there was. An end
 * that is not certain is left off.
 */
export function endsOf(spots: FoundSpot[], place: string | null, addressId: string | null): { from: Spot | null; to: Spot | null } {
  const newest = [...spots].reverse();
  const at = (spot: FoundSpot | undefined): Spot | null => (spot ? { lat: spot.lat, lng: spot.lng } : null);
  const shop = place ? bare(place) : "";
  const from = shop.length > 2 ? newest.find((spot) => !spot.address && spot.label && (bare(spot.label).includes(shop) || (bare(spot.label).length > 3 && shop.includes(bare(spot.label))))) : undefined;
  const theirs = newest.filter((spot) => spot.address);
  const different = new Set(theirs.map((spot) => `${spot.lat.toFixed(4)},${spot.lng.toFixed(4)}`));
  const to = (addressId ? theirs.find((spot) => spot.id === addressId) : undefined) ?? (different.size === 1 ? theirs[0] : undefined);
  return { from: at(from), to: at(to) };
}

/** What this chat's latest answers came across: places, the address the order is for, the shop. */
async function gathered(admin: SupabaseClient, chatId: string, here: unknown[]): Promise<{ spots: FoundSpot[]; addressId: string | null; place: string | null }> {
  const { data } = await admin.from("tensor_chat_traces").select("parts").eq("chat_id", chatId).order("created_at", { ascending: false }).limit(25);
  const parts = [...((data ?? []) as Array<{ parts: unknown }>).reverse().flatMap((row) => (Array.isArray(row.parts) ? row.parts : [])), ...here] as Array<{ name?: string; input?: Record<string, string> }>;
  const spots: FoundSpot[] = [];
  let addressId: string | null = null;
  let place: string | null = null;
  for (const { name, input } of parts) {
    try {
      if (input?.spots) spots.push(...(JSON.parse(input.spots) as FoundSpot[]));
      if (input?.address) addressId = input.address;
      if ((name === "show_basket" || name === "show_approval") && input?.card) place = (JSON.parse(input.card) as { place?: string }).place ?? place;
    } catch {
      // Not readable: the map does without it.
    }
  }
  return { spots, addressId, place };
}

/* ---------------------------------------------------------------------------
   Following
   --------------------------------------------------------------------------- */

/**
 * Starts following an order (or gives the one already followed). `here`: this answer's own steps,
 * not kept yet. Its map is drawn after, so nothing waits for it.
 */
export async function followOrder(
  admin: SupabaseClient,
  input: { userId: string; chatId: string; connectionId: string; slug: string; app: string; orderId: string; place?: string | null; here?: unknown[] },
): Promise<OrderRow | null> {
  if (!SHOPS[input.slug]) return null;
  const mine = () => admin.from(ORDERS).select("*").eq("user_id", input.userId).eq("connection_id", input.connectionId).eq("order_id", input.orderId).maybeSingle();
  const { data: known } = await mine();
  if (known) {
    const row = known as OrderRow;
    if (!row.place && input.place) await admin.from(ORDERS).update({ place: input.place }).eq("id", row.id);
    return { ...row, place: row.place ?? input.place ?? null };
  }
  const { spots, addressId, place } = await gathered(admin, input.chatId, input.here ?? []).catch((error: unknown) => {
    console.error("[Tensor Orders] Reading the chat's places failed", error);
    return { spots: [], addressId: null, place: null };
  });
  const shop = input.place ?? place;
  const { data, error } = await admin
    .from(ORDERS)
    // Looked at on the next sweep, not a minute after it.
    .insert({ user_id: input.userId, chat_id: input.chatId, connection_id: input.connectionId, order_id: input.orderId, app: input.app, place: shop, checked_at: new Date(Date.now() - EVERY_MS).toISOString() })
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") return ((await mine()).data as OrderRow | null) ?? null;
    throw error;
  }
  const row = data as OrderRow;
  const { from, to } = endsOf(spots, shop, addressId);
  console.info("[Tensor Orders] Following", { order: row.id, app: input.app, shopPlaced: Boolean(from), addressPlaced: Boolean(to) });
  void orderMap(from, to)
    .then((map) => (map ? admin.from(ORDERS).update({ map }).eq("id", row.id) : null))
    .catch((failure: unknown) => console.error("[Tensor Orders] Drawing the map failed", String(failure)));
  return row;
}

/** One of their orders, as its card shows it. */
export async function readOrder(admin: SupabaseClient, userId: string, id: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await admin.from(ORDERS).select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  const row = data as OrderRow | null;
  return row ? { id: row.id, app: row.app, place: row.place, state: row.state, since: row.since, pin: row.pin, map: row.map, over: Boolean(row.ended_at) } : null;
}

const rank = (state: OrderState) => ORDER_STATES.indexOf(state);

/** What changes with a look at an order: only ever forwards, and the code gone once it is over. */
export function moved(row: Pick<OrderRow, "state" | "pin">, seen: { state: OrderState | null; pin: string | null }, now: Date): { patch: Partial<OrderRow>; tell: OrderState | null } {
  const next = seen.state && rank(seen.state) > rank(row.state) ? seen.state : null;
  const over = (next ?? row.state) === "delivered" || (next ?? row.state) === "cancelled";
  return {
    patch: {
      failures: 0,
      pin: over ? null : (seen.pin ?? row.pin),
      ...(next ? { state: next, since: now.toISOString() } : {}),
      ...(over ? { ended_at: now.toISOString() } : {}),
    },
    tell: next === "on_way" || next === "arrived" || next === "cancelled" ? next : null,
  };
}

/** What happened, for Tensor to tell them in its own words. */
export function newsOf(state: OrderState, order: { app: string; place: string | null; pin: string | null }): string {
  const what = `Their ${order.app} order${order.place ? ` from ${order.place}` : ""}`;
  if (state === "arrived") return `${what} is here: the rider is at their address now, waiting for them.${order.pin ? ` The code the rider needs from them is ${order.pin}: say it.` : ""} One very short text, nothing else in it.`;
  if (state === "on_way") return `${what} just left and is on its way to them. One very short text; you will tell them when the rider is there. No arrival time: you do not have one.`;
  return `${what} was cancelled by the shop. Say so plainly, and offer to find something else. If they paid, what happens to the money is for ${order.app} to say: do not promise a refund, offer to look at the order.`;
}

/** Asks after every order still under way. Called every minute on every server; each look is one server's. */
export async function sweepOrders(admin: SupabaseClient, now = new Date()): Promise<void> {
  const { data, error } = await admin.from(ORDERS).select("*").is("ended_at", null).lte("checked_at", new Date(now.getTime() - EVERY_MS).toISOString()).order("checked_at", { ascending: true }).limit(PER_SWEEP);
  if (error) throw new Error(error.message);
  await Promise.all(
    ((data ?? []) as OrderRow[]).map(async (row) => {
      const { data: claimed } = await admin.from(ORDERS).update({ checked_at: now.toISOString() }).eq("id", row.id).eq("checked_at", row.checked_at).is("ended_at", null).select("id").maybeSingle();
      if (!claimed) return;
      if (now.getTime() - Date.parse(row.created_at) > FOLLOW_MS) {
        console.warn("[Tensor Orders] Not over after hours, no longer followed", { order: row.id, state: row.state });
        await admin.from(ORDERS).update({ ended_at: now.toISOString(), pin: null }).eq("id", row.id);
        return;
      }
      await look(admin, row, now).catch(async (failure: unknown) => {
        const failures = row.failures + 1;
        console.error("[Tensor Orders] Looking failed", { order: row.id, failures, error: String(failure).slice(0, 300) });
        await admin.from(ORDERS).update({ failures, ...(failures >= FAILURES_MAX ? { ended_at: now.toISOString(), pin: null } : {}) }).eq("id", row.id);
      });
    }),
  );
}

async function look(admin: SupabaseClient, row: OrderRow, now: Date): Promise<void> {
  const [{ servedTensorConnections }, { runRemoteTool }] = await Promise.all([import("@/lib/tensor-connectors"), import("@/lib/tensor-remote-connectors")]);
  const connection = (await servedTensorConnections(admin as never, row.user_id)).find((one) => one.id === row.connection_id);
  const shop = connection && SHOPS[connection.slug];
  if (!connection?.remote || !shop) throw new Error("The shop is not connected any more.");
  const answer = await runRemoteTool(admin as never, connection.id, connection.remote.organizationId, connection.remote.url, shop.status, { order_id: row.order_id });
  const seen = readStatus(answer);
  const { patch, tell } = moved(row, seen, now);
  // Learning the shop's own words for its states: the word alone, never what was ordered.
  if (patch.state || !seen.state) console.info("[Tensor Orders] Looked", { order: row.id, said: seen.said || "(no status)", state: patch.state ?? row.state, pin: Boolean(seen.pin) });
  const { error } = await admin.from(ORDERS).update(patch).eq("id", row.id);
  if (error) throw new Error(error.message);
  if (!tell) return;
  const { queueEvent } = await import("@/lib/tensor-check-ins");
  // The one before it, not told yet, is old news.
  await queueEvent(admin, { userId: row.user_id, key: `order:${row.id}`, now: true, replace: true, about: newsOf(tell, { app: row.app, place: row.place, pin: patch.pin ?? row.pin }) });
}
