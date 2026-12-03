import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { TensorCloudConfig } from "@/lib/tensor-cloud";
import type { ResearchRunRow } from "@/lib/tensor-research";
import { reportSummary } from "@/lib/tensor-research-summary";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Deep research asked for outside Tensor's chats: in a Dayroom thread or a Quality comment thread,
 * during a turn Cencori runs for it (lib/tensor-background-turn.ts). Nobody sees a research card
 * there, so the run belongs to that thread (its `elsewhere`), and when it is done its bottom line
 * is posted in the thread, with a link to the whole report for the account that owns it.
 */

const TENSOR_SITE = "https://www.tensorade.app";

/** The turn Cencori is running in a project's sandbox thread, if that thread is one of its own. */
export async function backgroundTurnOf(
  admin: Admin,
  taskId: string,
  sandboxThreadId: string | null,
): Promise<{ id: string; source: string } | null> {
  if (!sandboxThreadId) return null;
  const { data } = await admin
    .from("tensor_cloud_background_turns")
    .select("id, source")
    .eq("task_id", taskId)
    .eq("thread_id", sandboxThreadId)
    .in("status", ["queued", "running"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { id: string; source: string } | null) ?? null;
}

/**
 * The conversation a background turn's research belongs to: the thread it names (THREAD as the
 * turn was given it), else the first of the threads the turn is answering.
 */
export async function elsewhereFor(admin: Admin, taskId: string, turn: { id: string; source: string }, wanted: string): Promise<string | null> {
  if (turn.source === "dayroom") {
    const { data } = await admin
      .from("tensor_dayroom_messages")
      .select("installation_id, room_id, thread_root_id")
      .eq("background_turn_id", turn.id)
      .order("received_at", { ascending: true });
    const rows = (data ?? []) as Array<{ installation_id: string; room_id: string; thread_root_id: string }>;
    const row = rows.find((one) => `${one.room_id}:${one.thread_root_id}` === wanted) ?? rows[0];
    return row ? `dayroom:${row.installation_id}:${row.room_id}:${row.thread_root_id}` : null;
  }
  if (turn.source === "quality") {
    const { data } = await admin
      .from("tensor_cloud_quality_comments")
      .select("thread_id")
      .eq("background_turn_id", turn.id)
      .order("received_at", { ascending: true });
    const rows = (data ?? []) as Array<{ thread_id: string }>;
    const row = rows.find((one) => one.thread_id === wanted) ?? rows[0];
    return row ? `quality:${taskId}:${row.thread_id}` : null;
  }
  return null;
}

/** What the thread is told when the research ends. */
export function researchAnnouncement(run: Pick<ResearchRunRow, "id" | "question" | "report" | "status" | "error">): string {
  if (run.status === "completed" && run.report) {
    return [`Research done: "${run.question}"`, "", reportSummary(run.report), "", `Full report, with every source: ${TENSOR_SITE}/research/${run.id}`].join("\n");
  }
  return `The research on "${run.question}" didn't finish${run.error ? `: ${run.error.replace(/\.$/, "")}` : ""}. Ask me again and I'll pick it up.`;
}

/** Posts how the research went in the thread it was asked for in. */
export async function announceResearch(admin: Admin, cloud: TensorCloudConfig, run: ResearchRunRow): Promise<void> {
  const where = run.elsewhere?.split(":") ?? [];
  const text = researchAnnouncement(run);
  if (where[0] === "dayroom" && where.length === 4) {
    const [{ dayroomVoice }, { dayroomKey }] = await Promise.all([import("@/lib/tensor-dayroom-inbox"), import("@/lib/tensor-dayroom")]);
    const voice = dayroomVoice(admin, cloud);
    if (!voice) return;
    await voice.post({ installationId: where[1], roomId: where[2], rootId: where[3] }, text, dayroomKey(run.id, "research"));
    return;
  }
  if (where[0] === "quality" && where.length === 3) {
    const { qualityVoice, replyId } = await import("@/lib/tensor-quality-inbox");
    const voice = qualityVoice();
    if (!voice) return;
    await voice.reply({ taskId: where[1], threadId: where[2], userId: run.user_id }, replyId(run.id, where[2], "research"), text);
  }
}
