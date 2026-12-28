/**
 * One entry per account. Connecting an app again used to add a second entry beside the first, so
 * the same Google Calendar was listed twice and its tools handed to Tensor twice. Signing in again
 * now renews the entry it had (startTensorConnection); this puts right what was doubled before, and
 * what is doubled since by connecting an account that is already connected.
 *
 * Two different accounts at one app are both kept, each named by its address. Which is which is
 * asked of the app itself, and only once there are two. An app that cannot say keeps both: a
 * working connection is never removed on a guess.
 */

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { connectionOwner, managedStateOf } from "@/lib/embedded/managed-connectors";
import { executeOwnerTool } from "@/lib/integrations/composio";

type Admin = ReturnType<typeof createAdminClient>;

/** What the app says the account is, kept on the connection. `label` null: it could not say. */
type KnownAccount = { label: string | null; checked_at: string };

type Row = {
  id: string;
  project_id: string;
  connector_slug: string;
  status: string;
  created_at: string;
  metadata: Record<string, unknown> | null;
  owner_type?: string | null;
  tenant_id?: string | null;
  external_user_id?: string | null;
};

const COLUMNS = "id, project_id, connector_slug, status, metadata, owner_type, tenant_id, external_user_id, created_at";
/** An app that could not say is asked again after this. */
const ASK_AGAIN_MS = 24 * 60 * 60_000;

/** The tool that says whose account it is, for the apps that have one. */
const WHOSE: Record<string, { tool: string; args: Record<string, unknown> }> = {
  gmail: { tool: "GMAIL_GET_PROFILE", args: { user_id: "me" } },
  googlecalendar: { tool: "GOOGLECALENDAR_GET_CALENDAR", args: { calendar_id: "primary" } },
  googledrive: { tool: "GOOGLEDRIVE_GET_ABOUT", args: { fields: "user" } },
  outlook: { tool: "OUTLOOK_GET_PROFILE", args: {} },
  zoho_mail: { tool: "ZOHO_MAIL_ACCOUNTS_LIST_ACCOUNTS", args: {} },
};
const ADDRESS_KEYS = ["emailAddress", "primaryEmailAddress", "mail", "userPrincipalName", "email", "id"];
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The first address an app's answer gives for the account, nearest the top. */
export function addressIn(answer: unknown): string | null {
  let level: unknown[] = [answer];
  for (let depth = 0; depth < 6 && level.length; depth += 1) {
    const next: unknown[] = [];
    for (const value of level) {
      if (!value || typeof value !== "object") continue;
      if (Array.isArray(value)) {
        next.push(...value.slice(0, 20));
        continue;
      }
      const record = value as Record<string, unknown>;
      for (const key of ADDRESS_KEYS) {
        const found = record[key];
        if (typeof found === "string" && ADDRESS.test(found.trim())) return found.trim().toLowerCase();
      }
      next.push(...Object.values(record));
    }
    level = next;
  }
  return null;
}

/** Whose account a connection is, where it is known: X's name, or an address. */
export function accountOf(metadata: unknown): string | null {
  const held = metadata as { account?: Partial<KnownAccount>; x_account?: { username?: unknown } } | null;
  if (typeof held?.x_account?.username === "string") return `@${held.x_account.username}`;
  return typeof held?.account?.label === "string" ? held.account.label : null;
}

async function askWhose(admin: Admin, row: Row, now: number): Promise<string | null> {
  const known = (row.metadata?.account ?? null) as KnownAccount | null;
  if (known?.label) return known.label;
  if (known && now - Date.parse(known.checked_at) < ASK_AGAIN_MS) return null;
  const state = managedStateOf(row.metadata);
  const whose = state ? WHOSE[state.toolkit] : undefined;
  if (!state?.account_id || !whose) return null;
  let label: string | null = null;
  try {
    const answer = await executeOwnerTool({ owner: connectionOwner(row), toolkit: state.toolkit, accountId: state.account_id, tool: whose.tool, version: null, args: whose.args });
    label = answer.ok ? addressIn(answer.data) : null;
  } catch (error) {
    console.warn("[Tensor Connectors] An app could not say whose account it is", { app: state.toolkit, why: (error as Error)?.message?.slice(0, 200) });
  }
  const account: KnownAccount = { label, checked_at: new Date(now).toISOString() };
  // Only while it is still that sign-in: one renewed meanwhile may be another account.
  await admin.from("tool_connections").update({ metadata: { ...row.metadata, account } })
    .eq("id", row.id).eq("status", "active").eq("metadata->managed->>account_id", state.account_id);
  return label;
}

/** Which of one app's connections, newest first, only repeat another. Exported for tests. */
export function repeated(rows: ReadonlyArray<{ id: string; status: string; label: string | null }>): string[] {
  const working = rows.findIndex((row) => row.status === "active");
  if (working < 0) return [];
  const seen = new Set<string>();
  const labels = new Set(rows.filter((row) => row.status === "active").flatMap((row) => row.label ?? []));
  return rows.flatMap((row, at) => {
    if (row.status === "active") {
      if (!row.label) return [];
      if (seen.has(row.label)) return [row.id];
      seen.add(row.label);
      return [];
    }
    // Over, and since connected again: unless it is known to be another account's.
    const over = row.status === "expired" || row.status === "error";
    return over && at > working && (!row.label || labels.has(row.label)) ? [row.id] : [];
  });
}

/** Puts a person's doubled connections right. Cheap when there are none: one read. */
export async function settleDoubledConnections(admin: Admin, projectId: string, userId: string, now = Date.now()): Promise<number> {
  const { data, error } = await admin.from("tool_connections").select(COLUMNS)
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .neq("status", "revoked").order("created_at", { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  const apps = new Map<string, Row[]>();
  for (const row of (data ?? []) as unknown as Row[]) {
    // Servers they added themselves are each their own thing, whatever they are called.
    if ((row.metadata as { remote?: { custom?: unknown } } | null)?.remote?.custom) continue;
    apps.set(row.connector_slug, [...(apps.get(row.connector_slug) ?? []), row]);
  }
  let removed = 0;
  for (const rows of apps.values()) {
    if (rows.length < 2 || !rows.some((row) => row.status === "active")) continue;
    const working = rows.filter((row) => row.status === "active").length;
    const known = await Promise.all(rows.map(async (row) => ({
      id: row.id,
      status: row.status,
      label: row.status === "active" && working > 1 ? (accountOf(row.metadata) ?? (await askWhose(admin, row, now))) : accountOf(row.metadata),
    })));
    const { removeTensorConnection } = await import("@/lib/tensor-connectors");
    for (const id of repeated(known)) if (await removeTensorConnection(admin, userId, id)) removed += 1;
  }
  if (removed) console.info("[Tensor Connectors] Removed connections that repeated another", { removed });
  return removed;
}

/** The same, after a connection was made: a failure here is never the sign-in's. */
export async function settleAfterConnecting(admin: Admin, projectId: string, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  await settleDoubledConnections(admin, projectId, userId).catch((error: unknown) =>
    console.error("[Tensor Connectors] Settling doubled connections failed", (error as Error)?.message));
}
