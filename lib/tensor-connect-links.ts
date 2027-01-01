/**
 * The link behind a Connect button in a chat. An app's own sign-in page works for about ten
 * minutes, and a button stays in the conversation for good: pressed later it opened a dead page.
 * This one is ours and starts a new sign-in each time it is opened (app/api/tensor/connectors/open).
 *
 * It names the connection it is for and is signed, so it opens for that one alone; it does nothing
 * once that is connected or removed, and ends after a month.
 */

import { timingSafeEqual } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { signOAuthState } from "@/lib/embedded/oauth";
import { RENEWABLE, startTensorConnection, tensorConnectorHome, TensorConnectorError } from "@/lib/tensor-connectors";
import { remoteStateOf } from "@/lib/tensor-remote-connectors";

type Admin = ReturnType<typeof createAdminClient>;
/** Kept on the connection while it waits: where to go back to, and since when. */
type Waiting = { at: string; return_url: string | null };

const WORKS_FOR_MS = 30 * 24 * 60 * 60_000;

/** Zoho's sign-in first asks for a "Domain Extension", which people take for their own domain. */
const ZOHO = /^zoho(_mail|_books|_desk|_invoice|_inventory|_bigin)?$/;
export const asksZohoRegion = (slug: string): boolean => ZOHO.test(slug);

const signed = (id: string): string => signOAuthState(`tensor-connect:${id}`).slice(0, 24);

/** The connection a link is for, or null when it is not one of ours. */
export function readConnectLink(link: string): string | null {
  const [id = "", mark = "", ...rest] = link.split(".");
  if (rest.length || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const given = Buffer.from(mark);
  const right = Buffer.from(signed(id));
  return given.length === right.length && timingSafeEqual(given, right) ? id : null;
}

const waitingOf = (metadata: unknown): Waiting | null => {
  const open = (metadata as { open?: Partial<Waiting> } | null)?.open;
  return typeof open?.at === "string" ? { at: open.at, return_url: typeof open.return_url === "string" ? open.return_url : null } : null;
};

/** A link to connect this app, which works whenever it is opened. Nothing is started yet. */
export async function connectLink(admin: Admin, userId: string, slug: string, returnUrl: string | null): Promise<{ connectionId: string; url: string }> {
  const { projectId } = await tensorConnectorHome(admin);
  const { data: connector } = await admin.from("connectors").select("id, status").eq("slug", slug).maybeSingle();
  if ((connector as { status?: string } | null)?.status !== "active") throw new TensorConnectorError("That app cannot be connected.", 404);
  const open: Waiting = { at: new Date().toISOString(), return_url: returnUrl };
  // The same one a sign-in would renew, so there is still one entry for an account.
  const { data: ended } = await admin.from("tool_connections").select("id, metadata")
    .eq("project_id", projectId).eq("owner_type", "user").eq("external_user_id", userId).is("tenant_id", null)
    .eq("connector_slug", slug).in("status", RENEWABLE).order("created_at", { ascending: false }).limit(20);
  const last = ((ended ?? []) as Array<{ id: string; metadata: Record<string, unknown> | null }>).find((row) => !remoteStateOf(row.metadata)?.custom);
  let id = last?.id;
  if (last) {
    const { error } = await admin.from("tool_connections").update({ metadata: { ...last.metadata, open } }).eq("id", last.id);
    if (error) throw new Error(error.message);
  } else {
    const { data, error } = await admin.from("tool_connections").insert({
      project_id: projectId, owner_type: "user", tenant_id: null, external_user_id: userId,
      connector_id: (connector as { id: string }).id, connector_slug: slug, status: "pending", metadata: { open },
    }).select("id").single();
    if (error || !data) throw new Error(error?.message ?? "Could not start connecting that app.");
    id = (data as { id: string }).id;
  }
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://cencori.com").replace(/\/$/, "");
  return { connectionId: id!, url: `${base}/api/tensor/connectors/open/${id}.${signed(id!)}` };
}

export type Opened =
  | { kind: "connected"; returnUrl: string | null }
  | { kind: "over" }
  | { kind: "zoho" }
  | { kind: "go"; url: string };

/** What opening a link does now. `told`: they have read what to put in Zoho's form. */
export async function openConnectLink(admin: Admin, link: string, told: boolean, now = Date.now()): Promise<Opened> {
  const id = readConnectLink(link);
  if (!id) return { kind: "over" };
  const { projectId } = await tensorConnectorHome(admin);
  const { data } = await admin.from("tool_connections").select("id, status, connector_slug, external_user_id, metadata")
    .eq("id", id).eq("project_id", projectId).eq("owner_type", "user").maybeSingle();
  const row = data as { status: string; connector_slug: string; external_user_id: string; metadata: unknown } | null;
  if (!row) return { kind: "over" };
  const waiting = waitingOf(row.metadata);
  if (row.status === "active") return { kind: "connected", returnUrl: waiting?.return_url ?? null };
  if (!RENEWABLE.includes(row.status) || !waiting || now - Date.parse(waiting.at) > WORKS_FOR_MS) return { kind: "over" };
  if (asksZohoRegion(row.connector_slug) && !told) return { kind: "zoho" };
  const started = await startTensorConnection(admin, row.external_user_id, row.connector_slug, waiting.return_url);
  // Starting writes the connection anew; what makes this link work again goes back on it.
  const { data: fresh } = await admin.from("tool_connections").select("metadata").eq("id", started.connectionId).maybeSingle();
  await admin.from("tool_connections").update({ metadata: { ...((fresh as { metadata?: Record<string, unknown> } | null)?.metadata ?? {}), open: waiting } }).eq("id", started.connectionId);
  return started.authorizeUrl ? { kind: "go", url: started.authorizeUrl } : { kind: "connected", returnUrl: waiting.return_url };
}
