import "server-only";

import { after } from "next/server";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { ResearchState } from "@/lib/tensor-chats";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { readCloudAccess } from "@/lib/tensor-cloud-tasks";
import {
  createResearchRun,
  finishedResearchIn,
  hasFreeRewrite,
  openResearchRun,
  runResearch,
  type ResearchChat,
} from "@/lib/tensor-research";
import { readResearchAllowance } from "@/lib/tensor-research-allowance";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Starting deep research from a chat, plain or a project's: the same checks (the plan, one run at
 * a time, the month's runs, what an academic version is of and whether it is free) and the same
 * run, wherever it is asked for.
 */

/** Whether deep research can start in this chat now, for the instructions. Unknown reads as available. */
export async function researchState(admin: Admin, userId: string, chatId: ResearchChat | string): Promise<ResearchState> {
  try {
    const [running, access] = await Promise.all([openResearchRun(admin, chatId), readCloudAccess(admin, userId)]);
    if (running) return { kind: "running", question: running.question };
    if (!readTensorCloudConfig() || !access.tasks) return { kind: "plan_required" };
    const allowance = await readResearchAllowance(admin, userId);
    if (allowance.included === 0) return { kind: "not_included" };
    if (allowance.used >= allowance.included) return { kind: "used_up", included: allowance.included, resetsAt: allowance.resetsAt };
    return { kind: "available", left: allowance.included - allowance.used, included: allowance.included };
  } catch (error) {
    console.error("[Tensor Chats] Reading research state failed", error);
  }
  return { kind: "available" };
}

/** Starts research, saying in the log why when it does not, so a refusal can be traced. */
export async function beginResearch(
  admin: Admin,
  userId: string,
  chatId: ResearchChat | string,
  input: Record<string, string>,
): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
  const begun = await startResearch(admin, userId, chatId, input);
  if (!begun.ok) console.warn(`[Tensor Research] Not started for ${userId}: ${begun.error}`);
  return begun;
}

/** Records a research run and starts it after this answer; the run outlives the request. */
async function startResearch(
  admin: Admin,
  userId: string,
  chatId: ResearchChat | string,
  input: Record<string, string>,
): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
  const cloud = readTensorCloudConfig();
  if (!cloud) return { ok: false, error: "Deep research is not available right now." };
  try {
    if (!(await readCloudAccess(admin, userId)).tasks) {
      return { ok: false, error: "Deep research runs come with the Pro, Max and Ultra plans." };
    }
    if (await openResearchRun(admin, chatId)) {
      return { ok: false, error: "Research is already running in this chat. Wait for its report." };
    }
    // The academic version of research already done here is that research rewritten: not counted.
    // Tensor names the run it is of; it must be this chat's, and finished. An academic piece on a
    // new question names none and is a full run.
    let rewritesRunId: string | null = null;
    if (input.format === "academic" && input.rewrites) {
      const earlier = await finishedResearchIn(admin, chatId, input.rewrites);
      if (!earlier) {
        return { ok: false, error: "That research is not finished in this chat. Use the id of research listed as finished here, or leave rewrites out for new research." };
      }
      rewritesRunId = earlier.id;
    }
    // The first academic version of a piece of research is free; another of it counts.
    const free = Boolean(rewritesRunId) && !(await hasFreeRewrite(admin, rewritesRunId!));
    if (!free) {
      const allowance = await readResearchAllowance(admin, userId);
      if (allowance.included === 0) {
        return { ok: false, error: "Deep research runs come with the Pro, Max and Ultra plans." };
      }
      if (allowance.used >= allowance.included) {
        const when = allowance.resetsAt ? ` More come on ${allowance.resetsAt.slice(0, 10)}.` : "";
        return { ok: false, error: `This month's ${allowance.included} deep research runs are used.${when}` };
      }
    }
    const run = await createResearchRun(admin, {
      brief: input.brief,
      chat: chatId,
      format: input.format === "academic" ? "academic" : "brief",
      question: input.question,
      rewritesRunId,
      free,
      userId,
    });
    after(() =>
      runResearch(admin, cloud, run).catch((error) => console.error(`[Tensor Research] Run ${run.id} broke`, error)),
    );
    return { ok: true, runId: run.id };
  } catch (error) {
    console.error("[Tensor Chats] Starting research failed", error);
    return { ok: false, error: "The research could not be started. Try again shortly." };
  }
}
