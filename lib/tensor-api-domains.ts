import "server-only";

import { promises as dns } from "node:dns";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { gatewayHttpUrl, signDeployTicket, type TensorCloudConfig } from "@/lib/tensor-cloud";
import type { TensorCloudTask } from "@/lib/tensor-cloud-tasks";

/**
 * A Tensor API project's own domains: its published site served at www.theirbakery.com as well as
 * at <name>.cencori.app. A domain is added pending; once its DNS points at Tensor's domains edge
 * (a CNAME to DOMAINS_TARGET, or for a bare domain the edge's addresses) it is active, and the
 * gateway is told the site's whole list (signDeployTicket's "domain" action). The edge (the Tensor
 * repo's cloud/domains) gets each domain's certificate on its first visit, asking the gateway
 * whether it serves that domain, so nothing is issued for a domain that is not one of these.
 *
 * A domain belongs to one project. Taken by another account and still pending a day later, it can
 * be claimed: only whoever controls its DNS can make it active, so a pending claim holds nothing.
 */

type Admin = ReturnType<typeof createAdminClient>;

export const MAX_DOMAINS = 10;
const UNCLAIMED_AFTER_MS = 24 * 60 * 60_000;

/** What a customer's domain points at. */
export function domainsTarget(): string {
  return process.env.TENSOR_DOMAINS_TARGET?.trim().toLowerCase() || "domains.cencori.app";
}

export type DomainRow = {
  id: string;
  task_id: string;
  user_id: string;
  domain: string;
  status: "pending" | "active";
  error: string | null;
  created_at: string;
  checked_at: string | null;
  verified_at: string | null;
};

export class DomainError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

/** A hostname as kept, or null when it cannot be one of a project's domains. */
export function normalizeDomain(value: unknown, reserved: string[] = []): string | null {
  if (typeof value !== "string") return null;
  let host = value.trim().toLowerCase();
  host = host.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (host.length > 253 || !host.includes(".")) return null;
  const labels = host.split(".");
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null; // An address, not a name.
  for (const own of [...reserved, "cencori.app", "cencori.com", "tensorade.app"]) {
    if (own && (host === own || host.endsWith(`.${own}`))) return null;
  }
  return host;
}

export function domainJson(row: DomainRow) {
  const target = domainsTarget();
  const apex = row.domain.split(".").length === 2;
  return {
    domain: row.domain,
    status: row.status,
    error: row.error,
    // What to set at the domain's DNS provider.
    dns: apex
      ? { type: "A", name: row.domain, note: `Point the domain's A (and AAAA) records at the addresses ${target} has, or use your DNS provider's ALIAS/ANAME to ${target}.` }
      : { type: "CNAME", name: row.domain, value: target },
    created_at: row.created_at,
    verified_at: row.verified_at,
  };
}

export async function listDomains(admin: Admin, taskId: string): Promise<DomainRow[]> {
  const { data, error } = await admin.from("tensor_api_domains").select("*").eq("task_id", taskId).order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as DomainRow[];
}

/** Adds a domain to a project, pending, and checks it at once (its DNS may already be set). */
export async function addDomain(admin: Admin, config: TensorCloudConfig, task: TensorCloudTask, value: unknown, reserved: string[]): Promise<DomainRow> {
  const domain = normalizeDomain(value, reserved);
  if (!domain) throw new DomainError("domain must be a hostname like www.example.com.", 400, "bad_domain");
  const existing = await listDomains(admin, task.id);
  if (existing.some((row) => row.domain === domain)) return verifyDomain(admin, config, task, domain);
  if (existing.length >= MAX_DOMAINS) throw new DomainError(`A project can have ${MAX_DOMAINS} domains.`, 409, "domain_limit");

  const { data: held, error: heldError } = await admin.from("tensor_api_domains").select("*").eq("domain", domain).maybeSingle();
  if (heldError) throw heldError;
  if (held) {
    const row = held as DomainRow;
    const stale = row.status === "pending" && Date.now() - Date.parse(row.created_at) > UNCLAIMED_AFTER_MS;
    if (row.user_id !== task.user_id && !stale) throw new DomainError("That domain is already in use.", 409, "domain_taken");
    // Moved from another project of this account, or claimed from a stale pending one.
    const { error } = await admin.from("tensor_api_domains").delete().eq("id", row.id);
    if (error) throw error;
    if (row.status === "active") await syncDomains(admin, config, row.task_id).catch(() => undefined);
  }
  const { error } = await admin.from("tensor_api_domains").insert({ task_id: task.id, user_id: task.user_id, domain });
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new DomainError("That domain is already in use.", 409, "domain_taken");
    throw error;
  }
  return verifyDomain(admin, config, task, domain);
}

/** Looks at the domain's DNS again; active once it points at the edge, then the gateway is told. */
export async function verifyDomain(admin: Admin, config: TensorCloudConfig, task: TensorCloudTask, domain: string): Promise<DomainRow> {
  const found = await pointsAtUs(domain);
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("tensor_api_domains")
    .update(
      found.ok
        ? { status: "active", error: null, checked_at: now, verified_at: now }
        : { status: "pending", error: found.reason, checked_at: now, verified_at: null },
    )
    .eq("task_id", task.id)
    .eq("domain", domain)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new DomainError("That project has no such domain.", 404, "not_found");
  await syncDomains(admin, config, task.id);
  return data as DomainRow;
}

export async function removeDomain(admin: Admin, config: TensorCloudConfig, task: TensorCloudTask, value: unknown): Promise<void> {
  const domain = normalizeDomain(value);
  if (!domain) throw new DomainError("That project has no such domain.", 404, "not_found");
  const { data, error } = await admin.from("tensor_api_domains").delete().eq("task_id", task.id).eq("domain", domain).select("id");
  if (error) throw error;
  if (!data?.length) throw new DomainError("That project has no such domain.", 404, "not_found");
  await syncDomains(admin, config, task.id);
}

/**
 * Gives the gateway the project's active domains, the whole list. Nothing to do while the project
 * is not published (publishing calls this again), and an unpublished site's domains were dropped
 * by the gateway with it. Throws when the gateway did not take them.
 */
export async function syncDomains(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<void> {
  const { readDeployment } = await import("@/lib/tensor-cloud-tasks");
  const deployment = await readDeployment(admin, taskId);
  if (!deployment?.published_at) return;
  const { data: task, error: taskError } = await admin.from("tensor_cloud_tasks").select("user_id").eq("id", taskId).maybeSingle();
  if (taskError) throw taskError;
  if (!task) return;
  const active = (await listDomains(admin, taskId)).filter((row) => row.status === "active").map((row) => row.domain);
  const ticket = signDeployTicket(
    { userId: (task as { user_id: string }).user_id, taskId, name: deployment.name, action: "domain", domains: active },
    config.ticketSecret,
  );
  const response = await fetch(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites/domains?ticket=${encodeURIComponent(ticket)}`, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    console.error(`[Tensor API] The gateway did not take the domains of ${taskId}: ${response.status}`);
    throw new DomainError("The domain could not be set up just now. Try again shortly.", 503, "unavailable");
  }
}

/** Whether a domain's DNS reaches the edge: a CNAME to it, or the same addresses. */
export async function pointsAtUs(domain: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const target = domainsTarget();
  const cnames = await dns.resolveCname(domain).catch(() => [] as string[]);
  if (cnames.some((name) => name.toLowerCase().replace(/\.$/, "") === target)) return { ok: true };
  const [ours4, ours6, theirs4, theirs6] = await Promise.all([
    dns.resolve4(target).catch(() => [] as string[]),
    dns.resolve6(target).catch(() => [] as string[]),
    dns.resolve4(domain).catch(() => [] as string[]),
    dns.resolve6(domain).catch(() => [] as string[]),
  ]);
  const ours = new Set([...ours4, ...ours6]);
  const theirs = [...theirs4, ...theirs6];
  if (theirs.length && theirs.every((address) => ours.has(address))) return { ok: true };
  if (!theirs.length && !cnames.length) return { ok: false, reason: `The domain has no DNS records yet. Add a CNAME to ${target}.` };
  return { ok: false, reason: `The domain does not point at ${target} yet. DNS changes can take a while to be seen.` };
}
