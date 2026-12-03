import type { NextRequest } from "next/server";
import { researchDelete, researchGet, researchPut } from "@/lib/tensor-research-api";

type Context = { params: Promise<{ runId: string }> };

/**
 * A research run from any chat, plain or a project's, for its owner (lib/tensor-research-api.ts):
 * its progress, its files (?file=, &format=), Stop (DELETE), and an edit to its report (PUT).
 */
export async function GET(request: NextRequest, context: Context) {
  const { runId } = await context.params;
  return researchGet(request, runId, null);
}

export async function DELETE(request: NextRequest, context: Context) {
  const { runId } = await context.params;
  return researchDelete(request, runId, null);
}

export async function PUT(request: NextRequest, context: Context) {
  const { runId } = await context.params;
  return researchPut(request, runId, null);
}
