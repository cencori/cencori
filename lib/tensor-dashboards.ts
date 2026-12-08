/**
 * Tensor's two dashboards on the web: the bots one and the classic one (projects and their chats).
 * Someone on the bots preview (botsPreview) switches between them; the one they are on is kept
 * per account, and how they use each is recorded (database/brimble/7200_tensor_dashboards.sql).
 */

type Admin = { from: (table: string) => any };

export const DASHBOARDS = ["bots", "classic"] as const;
export type Dashboard = (typeof DASHBOARDS)[number];

export const EVENT_KINDS = ["open", "active", "message"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

const CHOICES = "tensor_dashboards";
const EVENTS = "tensor_dashboard_events";

/** At most this many events in one report: a page reports a few a minute. */
export const MAX_EVENTS = 50;

export function isDashboard(value: unknown): value is Dashboard {
  return typeof value === "string" && (DASHBOARDS as readonly string[]).includes(value);
}

/** The dashboard they are on; the bots one until they choose the other. */
export async function readDashboard(admin: Admin, userId: string): Promise<Dashboard> {
  const { data, error } = await admin.from(CHOICES).select("dashboard").eq("user_id", userId).maybeSingle();
  if (error) {
    console.error("[Tensor Dashboards] Reading the dashboard failed", error);
    return "bots";
  }
  return isDashboard(data?.dashboard) ? data.dashboard : "bots";
}

/** Moves them to a dashboard, and notes the switch when it is one. */
export async function chooseDashboard(admin: Admin, userId: string, dashboard: Dashboard): Promise<void> {
  const from = await readDashboard(admin, userId);
  const { error } = await admin.from(CHOICES).upsert({ user_id: userId, dashboard, chosen_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw error;
  if (from !== dashboard) await record(admin, [{ user_id: userId, dashboard, kind: "switch", detail: { from } }]);
}

/** One thing that happened on a dashboard, as a page reports it. */
export type ReportedEvent = { dashboard: Dashboard; kind: EventKind; detail: Record<string, string>; at: string };

/**
 * The events a page sent, kept to what is known: a dashboard, a kind, short text details, and a time
 * no later than now and no earlier than a day ago. The rest is dropped.
 */
export function cleanEvents(raw: unknown, now = Date.now()): ReportedEvent[] {
  if (!Array.isArray(raw)) return [];
  const kept: ReportedEvent[] = [];
  for (const item of raw.slice(0, MAX_EVENTS)) {
    if (!item || typeof item !== "object") continue;
    const { dashboard, kind, detail, at } = item as Record<string, unknown>;
    if (!isDashboard(dashboard) || typeof kind !== "string" || !(EVENT_KINDS as readonly string[]).includes(kind)) continue;
    const when = typeof at === "string" ? Date.parse(at) : NaN;
    const time = Number.isFinite(when) && when <= now && when > now - 86_400_000 ? when : now;
    const details: Record<string, string> = {};
    if (detail && typeof detail === "object") {
      for (const [key, value] of Object.entries(detail as Record<string, unknown>).slice(0, 4)) {
        if (/^[a-z_]{1,20}$/.test(key) && typeof value === "string") details[key] = value.slice(0, 200);
      }
    }
    kept.push({ dashboard, kind: kind as EventKind, detail: details, at: new Date(time).toISOString() });
  }
  return kept;
}

/** Keeps what a page reported. Never fails the page: a lost event is only a lost event. */
export async function recordEvents(admin: Admin, userId: string, events: ReportedEvent[]): Promise<void> {
  if (!events.length) return;
  await record(
    admin,
    events.map((event) => ({ user_id: userId, dashboard: event.dashboard, kind: event.kind, detail: event.detail, at: event.at })),
  );
}

async function record(admin: Admin, rows: Record<string, unknown>[]): Promise<void> {
  const { error } = await admin.from(EVENTS).insert(rows);
  if (error) console.error("[Tensor Dashboards] Recording events failed", error);
}
