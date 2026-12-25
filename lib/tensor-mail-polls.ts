import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { takeInMail, type Mail } from "@/lib/tensor-mail-alerts";

/*
 * Mailboxes that send no word of new mail (Zoho Mail has no triggers at the provider): Tensor looks
 * itself, every few minutes, for the people who asked to be told of email as it comes. Each look is
 * a paid call at the provider, so nobody is looked in on who has not asked, and nobody at night;
 * the first look of the morning takes in what came meanwhile.
 */

const POLLS = "tensor_mail_polls";
const TOOLKIT = "zoho_mail";
const EVERY_MS = 5 * 60_000;
/** After a look that failed. */
const AFTER_FAILURE_MS = 30 * 60_000;
const PER_SWEEP = 20;
const NEWEST = 30;
const FROM_HOUR = 6;
const UNTIL_HOUR = 23;
/** Where a Zoho account can live; tried in turn until one knows theirs. */
const REGIONS = ["com", "eu", "in", "uk"];

type Poll = { connection_id: string; user_id: string; account_id: string; mailbox: string | null; region: string | null; last_mail_at: string; checked_at: string };
type Row = Record<string, unknown>;

/** The first list of objects with `key` in an answer, however it is wrapped (or sent as JSON text). */
export function rowsWith(value: unknown, key: string, depth = 0): Row[] {
  if (depth > 6 || value === null || value === undefined) return [];
  if (typeof value === "string") {
    if (!/^\s*[[{]/.test(value)) return [];
    try {
      return rowsWith(JSON.parse(value), key, depth + 1);
    } catch {
      return [];
    }
  }
  if (typeof value !== "object") return [];
  if (Array.isArray(value)) {
    const rows = value.filter((one): one is Row => Boolean(one) && typeof one === "object" && key in (one as Row));
    if (rows.length) return rows;
  }
  for (const inside of Object.values(value)) {
    const rows = rowsWith(inside, key, depth + 1);
    if (rows.length) return rows;
  }
  return [];
}

const words = (value: unknown, max: number) => (typeof value === "string" || typeof value === "number" ? String(value) : "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, max);

/** Zoho's list of emails as Tensor reads mail, newest last. */
export function zohoMails(data: unknown, accountId: string): Array<Mail & { at: string }> {
  return rowsWith(data, "messageId")
    .flatMap((row) => {
      const received = Number(row.receivedTime ?? row.sentDateInGMT);
      const id = words(row.messageId, 100);
      if (!id || !Number.isFinite(received) || received <= 0) return [];
      const address = words(row.fromAddress, 200);
      const sender = words(row.sender, 200);
      return [
        {
          accountId,
          id,
          threadId: words(row.threadId, 100),
          from: sender && address && !address.includes(sender) ? `${sender} <${address}>` : address || sender,
          to: words(row.toAddress, 200),
          subject: words(row.subject, 200),
          text: words(row.summary, 1_000),
          labels: [],
          at: new Date(received).toISOString(),
          bulk: false,
        },
      ];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

function hourWhere(at: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(at));
}

/** Looks in the mailboxes that are due. Called every minute on every server; each look is one server's. */
export async function pollMail(admin: SupabaseClient, now = new Date()): Promise<void> {
  const { data: wishes, error } = await admin.from("tensor_mail_wishes").select("user_id").limit(1000);
  if (error) throw new Error(error.message);
  if (!wishes?.length) return;
  const { data: offRows, error: offError } = await admin.from("tensor_mail_off").select("user_id").limit(1000);
  if (offError) throw new Error(offError.message);
  const off = new Set(((offRows ?? []) as Array<{ user_id: string }>).map((row) => row.user_id));
  const asked = ((wishes ?? []) as Array<{ user_id: string }>).map((row) => row.user_id).filter((id) => !off.has(id));
  if (!asked.length) return;

  const [{ composioConfigured }, { tensorConnectorHome }, { managedStateOf }] = await Promise.all([
    import("@/lib/integrations/composio"),
    import("@/lib/tensor-connectors"),
    import("@/lib/embedded/managed-connectors"),
  ]);
  if (!composioConfigured()) return;
  const { projectId } = await tensorConnectorHome(admin as never);
  const connections: Array<{ id: string; userId: string; accountId: string }> = [];
  for (let at = 0; at < asked.length; at += 100) {
    const { data, error: failed } = await admin
      .from("tool_connections")
      .select("id, external_user_id, metadata")
      .eq("project_id", projectId)
      .eq("owner_type", "user")
      .is("tenant_id", null)
      .eq("status", "active")
      .eq("metadata->managed->>toolkit", TOOLKIT)
      .in("external_user_id", asked.slice(at, at + 100));
    if (failed) throw new Error(failed.message);
    for (const row of (data ?? []) as Array<{ id: string; external_user_id: string; metadata: unknown }>) {
      const accountId = managedStateOf(row.metadata)?.account_id;
      if (accountId) connections.push({ id: row.id, userId: row.external_user_id, accountId });
    }
  }
  if (!connections.length) return;

  const { data: kept, error: keptError } = await admin.from(POLLS).select("*").in("connection_id", connections.map((one) => one.id));
  if (keptError) throw new Error(keptError.message);
  const polls = new Map(((kept ?? []) as Poll[]).map((poll) => [poll.connection_id, poll]));
  const { readUserTimeZone } = await import("@/lib/tensor-schedules");
  let looked = 0;
  for (const one of connections) {
    if (looked >= PER_SWEEP) break;
    const poll = polls.get(one.id);
    if (!poll) {
      // From now on: what is already there is not news.
      await admin.from(POLLS).insert({ connection_id: one.id, user_id: one.userId, account_id: one.accountId, last_mail_at: now.toISOString(), checked_at: new Date(now.getTime() - EVERY_MS).toISOString() });
      continue;
    }
    if (now.getTime() - Date.parse(poll.checked_at) < EVERY_MS) continue;
    const hour = hourWhere(now, await readUserTimeZone(admin, one.userId));
    if (hour < FROM_HOUR || hour >= UNTIL_HOUR) continue;
    const { data: mine } = await admin.from(POLLS).update({ checked_at: now.toISOString() }).eq("connection_id", one.id).eq("checked_at", poll.checked_at).select("connection_id").maybeSingle();
    if (!mine) continue;
    looked += 1;
    await look(admin, { ...poll, account_id: one.accountId }, projectId).catch(async (failure: unknown) => {
      console.error("[Tensor Mail] Looking in a Zoho mailbox failed", { user: one.userId, error: String(failure).slice(0, 300) });
      await admin.from(POLLS).update({ checked_at: new Date(now.getTime() + AFTER_FAILURE_MS - EVERY_MS).toISOString() }).eq("connection_id", one.id);
    });
  }
}

async function look(admin: SupabaseClient, poll: Poll, projectId: string): Promise<void> {
  const { executeOwnerTool } = await import("@/lib/integrations/composio");
  const run = async (tool: string, args: Row) => {
    const ran = await executeOwnerTool({ owner: { projectId, externalUserId: poll.user_id }, toolkit: TOOLKIT, accountId: poll.account_id, tool, args });
    if (!ran.ok) throw new Error(ran.error ?? "refused");
    return ran.data;
  };
  let { mailbox, region } = poll;
  if (!mailbox) {
    let failure: unknown = new Error("No mailbox found");
    for (const place of REGIONS) {
      try {
        const id = words(rowsWith(await run("ZOHO_MAIL_ACCOUNTS_LIST_ACCOUNTS", { region: place }), "accountId")[0]?.accountId, 60);
        if (!id) continue;
        mailbox = id;
        region = place;
        break;
      } catch (error) {
        failure = error;
      }
    }
    if (!mailbox) throw failure;
    await admin.from(POLLS).update({ mailbox, region }).eq("connection_id", poll.connection_id);
    console.info("[Tensor Mail] Watching a Zoho mailbox", { user: poll.user_id, region });
  }
  const data = await run("ZOHO_MAIL_MESSAGES_LIST_EMAILS", { account_id: mailbox, limit: NEWEST, sort_by: "date", sort_order: false, ...(region ? { region } : {}) });
  const since = Date.parse(poll.last_mail_at);
  const fresh = zohoMails(data, poll.account_id).filter((mail) => Date.parse(mail.at) > since);
  if (!fresh.length) return;
  // One at a time, so several are told together in one text, in order.
  for (const mail of fresh) await takeInMail(admin, mail, poll.user_id);
  await admin.from(POLLS).update({ last_mail_at: fresh.at(-1)!.at }).eq("connection_id", poll.connection_id);
}
