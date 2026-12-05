import "server-only";

import { randomBytes } from "crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Sends to many people from a business Tensor runs (lib/studio/broadcast.ts), in two steps so it
 * is always the owner's decision: a preview (who and how many, by which way, who is skipped) with
 * a code, which Tensor shows the owner; and the send, which only that code starts, after their yes.
 * The send runs in the background; its outcome is kept for Tensor to read back.
 */

const SLUG = "tensor-sends";
const CODE_TTL_MS = 30 * 60_000;

type Pending = { code: string; kind: "news" | "owed"; say: string; phones: string[]; facts: Record<string, Record<string, unknown>>; at: string };
type Done = { kind: "news" | "owed"; say: string; total: number; started_at: string; outcome: Record<string, unknown> | null };
type Metadata = { kind: "tensor_sends"; pending: Pending | null; recent: Done[] };

async function row(admin: Admin, projectId: string): Promise<{ id: string | null; metadata: Metadata }> {
  const { data } = await admin.from("tool_connections").select("id, metadata").eq("project_id", projectId).eq("connector_slug", SLUG).limit(1).maybeSingle();
  const metadata = (data?.metadata ?? null) as Metadata | null;
  return { id: (data?.id as string | undefined) ?? null, metadata: metadata?.kind === "tensor_sends" ? metadata : { kind: "tensor_sends", pending: null, recent: [] } };
}

async function save(admin: Admin, projectId: string, id: string | null, metadata: Metadata): Promise<void> {
  if (id) await admin.from("tool_connections").update({ metadata }).eq("id", id);
  else await admin.from("tool_connections").insert({ project_id: projectId, connector_slug: SLUG, owner_type: "platform", status: "active", metadata });
}

/** Step one: who would get it, and how; and the code that sends exactly this once the owner says yes. */
export async function prepareSend(
  admin: Admin,
  projectId: string,
  input: { kind: "news" | "owed"; say: string; phones: string[]; facts?: Record<string, Record<string, unknown>> },
) {
  const [{ listPeople }, { plan, MAX_PER_SEND }] = await Promise.all([import("@/lib/studio/people"), import("@/lib/studio/broadcast")]);
  const people = await listPeople(admin, projectId, { phones: input.phones, limit: 2000 });
  const recipients = people.map((person) => ({ person }));
  const counted = plan(recipients, input.kind);
  const code = randomBytes(3).toString("hex");
  const current = await row(admin, projectId);
  await save(admin, projectId, current.id, {
    ...current.metadata,
    pending: { code, kind: input.kind, say: input.say, phones: people.map((person) => person.phone), facts: input.facts ?? {}, at: new Date().toISOString() },
  });
  return { ...counted, over_limit: Math.max(0, counted.total - MAX_PER_SEND), limit: MAX_PER_SEND, code, sample: people.slice(0, 8).map((person) => person.name ?? `+${person.phone}`) };
}

/** Step two: the owner said yes to exactly what was previewed. Runs in the background. */
export async function startSend(admin: Admin, projectId: string, code: string): Promise<{ ok: true; total: number } | { ok: false; message: string }> {
  const current = await row(admin, projectId);
  const pending = current.metadata.pending;
  if (!pending || pending.code !== code || Date.now() - Date.parse(pending.at) > CODE_TTL_MS) {
    return { ok: false, message: "That send was not prepared, or its preview is more than 30 minutes old: prepare it again and show the owner." };
  }
  const started: Done = { kind: pending.kind, say: pending.say, total: pending.phones.length, started_at: new Date().toISOString(), outcome: null };
  await save(admin, projectId, current.id, { ...current.metadata, pending: null, recent: [started, ...current.metadata.recent].slice(0, 10) });
  void (async () => {
    const [{ listPeople }, { sendToPeople }] = await Promise.all([import("@/lib/studio/people"), import("@/lib/studio/broadcast")]);
    const people = await listPeople(admin, projectId, { phones: pending.phones, limit: 2000 });
    const outcome = await sendToPeople(admin, projectId, {
      kind: pending.kind,
      say: pending.say,
      recipients: people.map((person) => ({ person, facts: pending.facts[person.phone] })),
    }).catch((error) => ({ error: error instanceof Error ? error.message : "The send broke off." }));
    const after = await row(admin, projectId);
    await save(admin, projectId, after.id, {
      ...after.metadata,
      recent: after.metadata.recent.map((item) => (item.started_at === started.started_at ? { ...item, outcome: outcome as Record<string, unknown> } : item)),
    });
    console.info("[Tensor Business] Send done", { project: projectId, kind: pending.kind, outcome });
  })().catch((error) => console.error("[Tensor Business] Send failed", error));
  return { ok: true, total: pending.phones.length };
}

export async function recentSends(admin: Admin, projectId: string): Promise<Done[]> {
  return (await row(admin, projectId)).metadata.recent;
}
