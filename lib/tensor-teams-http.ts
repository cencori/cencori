import "server-only";

import { NextResponse } from "next/server";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { readQualityConfig, syncQualityTeam } from "@/lib/tensor-quality";
import { TeamError } from "@/lib/tensor-teams";

type Admin = ReturnType<typeof createAdminClient>;

// What the team routes (app/api/tensor/teams/**) share.

export function teamJson(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export function teamFailed(error: unknown, what: string) {
  if (error instanceof TeamError) return teamJson({ error: error.message }, error.status);
  console.error(`[Tensor Teams] ${what} failed`, error);
  return teamJson({ error: "Tensor could not do that. Try again shortly." }, 503);
}

/** Where an invitation's link takes the person: Tensor's own site. */
export function inviteUrl(token: string): string {
  const origin = (process.env.TENSOR_WEB_ORIGIN?.trim() || "https://tensorade.app").replace(/\/+$/, "");
  return `${origin}/invite/${encodeURIComponent(token)}`;
}

/**
 * After the team's people change: Quality is told, so new members land on the team's apps signed
 * in and people who left no longer do. Only for a team that has Quality on somewhere. Never fails
 * the change it follows.
 */
export async function teamChanged(admin: Admin, teamId: string): Promise<void> {
  try {
    const config = readQualityConfig();
    if (!config) return;
    const { data } = await admin.from("tensor_cloud_quality").select("task_id").eq("user_id", teamId).limit(1);
    if (!data?.length) return;
    await syncQualityTeam(admin, config, teamId);
  } catch (error) {
    console.error("[Tensor Teams] Telling Quality about the team's people failed", error);
  }
}
