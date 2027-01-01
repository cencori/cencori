import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import type { FileBucket } from "@/lib/storage/files";

/**
 * Everything Tensor holds about someone, removed when they delete their account (the app's Settings
 * and the web's profile page). The login alone used to go: their chats, memory and schedules stayed,
 * and Tensor could still text them.
 *
 * What is kept: the billing account, its payments and its usage, which the books need. What a team
 * owns stays with the team.
 *
 * It can be run again: a step that fails stops the login from being deleted, so they can try again
 * and what is left goes then. Telling another company (GitHub, X, Meta) is tried, never waited on.
 */

/** Rows by `user_id`. What hangs off a chat, a bot or a project goes with it (on delete cascade). */
export const THEIR_TABLES = [
  // First what could still reach them, or act for them.
  "tensor_push_devices", "tensor_whatsapp_links", "tensor_whatsapp_link_codes", "tensor_own_whatsapp",
  "tensor_chat_schedules", "tensor_check_ins", "tensor_follow_ups", "tensor_mail_polls", "tensor_mail_watches",
  "tensor_mail_wishes", "tensor_mail_seen", "tensor_mail_off", "tensor_bot_jobs", "tensor_macs",
  // The keys to their other accounts.
  "tensor_cloud_github_accounts", "tensor_supabase_accounts", "tensor_pawabase_accounts", "tensor_cencori_accounts",
  // What they said and what was made for them.
  "tensor_orders", "tensor_said_notes", "tensor_voice_notes", "tensor_voice_notes_off", "tensor_whatsapp_messages",
  "tensor_documents", "tensor_sheets", "tensor_dashboard_events", "tensor_dashboards", "tensor_lessons",
  "tensor_memory_turns", "tensor_memory_summaries", "tensor_memory_settings", "tensor_chat_summaries",
  "tensor_bot_groups", "tensor_bots", "tensor_chats", "tensor_user_time_zones", "tensor_api_domains", "tensor_dayroom_installations",
  // Their places in other people's projects and teams.
  "tensor_project_members", "tensor_team_members", "tensor_team_plan_seats",
] as const;

/** A table a database does not have (yet) holds nothing of theirs. */
const missing = (error: { code?: string } | null) => error?.code === "42P01" || error?.code === "PGRST205";

const PAGE = 500;

async function idsOf(admin: SupabaseClient, table: string, userId: string): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const { data, error } = await admin.from(table).select("id").eq("user_id", userId).order("id").range(ids.length, ids.length + PAGE - 1);
    if (missing(error)) return ids;
    if (error) throw new Error(`Could not read ${table}: ${error.message}`);
    ids.push(...(data ?? []).map((row) => String((row as { id: unknown }).id)));
    if ((data ?? []).length < PAGE) return ids;
  }
}

/** No card of theirs is charged again. */
async function stopRenewing(admin: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await admin.from("basecode_billing_accounts").select("id").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return;
  const accountId = String((data as { id: unknown }).id);
  const off = await admin.from("tensor_renewals").update({ auto_renew: false }).eq("account_id", accountId);
  if (off.error && !missing(off.error)) throw new Error(off.error.message);
  const { forgetCard } = await import("@/lib/tensor-renewals");
  await tried("Forgetting their card", () => forgetCard(admin as never, accountId));
}

const HOUR_MS = 60 * 60_000;

/**
 * The gateway logs every model call with its words, but not whose it was: the usage written for the
 * account names the calls. The lines stay, for what they cost; the words and the address go.
 */
async function clearCallLogs(admin: SupabaseClient, userId: string): Promise<void> {
  const { data: account, error: unread } = await admin.from("basecode_billing_accounts").select("id").eq("user_id", userId).maybeSingle();
  if (unread) throw new Error(unread.message);
  if (!account) return;
  const batch = 100;
  for (let at = 0; ; at += batch) {
    const { data, error } = await admin.from("basecode_usage_events").select("gateway_request_id, created_at")
      .eq("account_id", (account as { id: string }).id).not("gateway_request_id", "is", null)
      .order("created_at").order("id").range(at, at + batch - 1);
    if (error) throw new Error(error.message);
    const calls = (data ?? []) as Array<{ gateway_request_id: string; created_at: string }>;
    if (!calls.length) return;
    // Bounded by time as well: that is what the log is indexed by.
    const { error: kept } = await admin.from("ai_requests")
      .update({ request_payload: {}, response_payload: null, ip_address: null })
      .in("request_id", calls.map((call) => call.gateway_request_id))
      .gte("created_at", new Date(Date.parse(calls[0].created_at) - HOUR_MS).toISOString())
      .lte("created_at", new Date(Date.parse(calls[calls.length - 1].created_at) + HOUR_MS).toISOString());
    if (kept) throw new Error(`Could not clear the call logs: ${kept.message}`);
    if (calls.length < batch) return;
  }
}

/** Done if it can be: another company's answer does not decide whether an account is deleted. */
async function tried(what: string, step: () => Promise<unknown>): Promise<void> {
  await step().catch((error) => console.error(`[Tensor Erase] ${what} failed`, error instanceof Error ? error.message : "unknown"));
}

async function disconnectApps(admin: SupabaseClient, userId: string): Promise<void> {
  const { listTensorConnections, removeTensorConnection } = await import("@/lib/tensor-connectors");
  const { disconnectOwnWhatsApp } = await import("@/lib/tensor-own-whatsapp");
  await tried("Disconnecting their WhatsApp", () => disconnectOwnWhatsApp(admin, userId));
  await tried("Disconnecting their apps", async () => {
    for (const one of await listTensorConnections(admin as never, userId)) {
      await tried(`Disconnecting app ${one.id}`, () => removeTensorConnection(admin as never, userId, one.id));
    }
  });
  // Whatever the companies answered, the keys kept here stop being used.
  const { error } = await admin.from("tool_connections").update({ status: "revoked" }).eq("owner_type", "user").eq("external_user_id", userId);
  if (error && !missing(error)) throw new Error(error.message);
}

/** Their projects, with the computers, disks and published sites that go with them. */
async function removeProjects(admin: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await admin.from("tensor_cloud_tasks").select("*").eq("user_id", userId).neq("status", "deleted");
  if (error) throw new Error(error.message);
  if (data?.length) {
    const [{ readTensorCloudConfig, sitesFly }, { destroyTask }, { SandboxMachines }] = await Promise.all([
      import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-tasks"), import("@/lib/tensor-agent37"),
    ]);
    const config = readTensorCloudConfig();
    if (!config) throw new Error("Their projects cannot be removed: the cloud is not set up here.");
    for (const task of data) await destroyTask(admin as never, new SandboxMachines(config), task as never, sitesFly(config));
  }
  // A removed project's row is kept, for the machines on record; what it was called is not.
  const { error: renamed } = await admin.from("tensor_cloud_tasks")
    .update({ title: null, repository_url: "", repository_ref: null }).eq("user_id", userId);
  if (renamed) throw new Error(renamed.message);
}

/** Their pictures, files and recordings, by the folders each kind is kept in. */
async function removeKeptFiles(userId: string, chats: string[], sheets: string[], tasks: string[]): Promise<void> {
  const { listFiles, removeFiles } = await import("@/lib/storage/files");
  const seen = createHash("sha256").update(`tensor-pictures:${userId}`).digest("hex").slice(0, 32);
  const folders: Array<[FileBucket, string]> = [
    ["avatars", userId],
    ["tensor-voice", userId],
    ["tensor-document-images", userId],
    ["tensor-images", `seen/${seen}`],
    ...chats.flatMap((id): Array<[FileBucket, string]> => [["tensor-images", `chats/${id}`], ["tensor-files", `chats/${id}`]]),
    ...sheets.map((id): [FileBucket, string] => ["tensor-files", `sheets/${id}`]),
    ...tasks.map((id): [FileBucket, string] => ["tensor-images", id]),
  ];
  for (let at = 0; at < folders.length; at += 10) {
    await Promise.all(folders.slice(at, at + 10).map(async ([bucket, folder]) => {
      // A listing holds a thousand at most; what is removed makes room for the rest.
      for (let round = 0; round < 50; round += 1) {
        const keys = await listFiles(bucket, folder);
        if (!keys.length) return;
        await removeFiles(bucket, keys);
      }
    }));
  }
}

export async function eraseTensorData(admin: SupabaseClient, userId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error("Not a person's id.");
  await stopRenewing(admin, userId);
  const [chats, sheets, tasks] = await Promise.all([
    idsOf(admin, "tensor_chats", userId), idsOf(admin, "tensor_sheets", userId), idsOf(admin, "tensor_cloud_tasks", userId),
  ]);
  await disconnectApps(admin, userId);
  await removeProjects(admin, userId);
  const { error: keys } = await admin.from("tensor_api_keys").update({ revoked_at: new Date().toISOString() }).eq("user_id", userId).is("revoked_at", null);
  if (keys && !missing(keys)) throw new Error(keys.message);
  const { forgetEverything } = await import("@/lib/tensor-memory");
  await forgetEverything(admin as never, userId);
  await clearCallLogs(admin, userId);
  // Before the rows that say where they are.
  await removeKeptFiles(userId, chats, sheets, tasks);
  for (const table of THEIR_TABLES) {
    const { error } = await admin.from(table).delete().eq("user_id", userId);
    if (error && !missing(error)) throw new Error(`Could not clear ${table}: ${error.message}`);
  }
}
