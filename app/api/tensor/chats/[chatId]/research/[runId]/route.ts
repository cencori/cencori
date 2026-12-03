import type { NextRequest } from "next/server";
import { researchDelete, researchGet, researchPut } from "@/lib/tensor-research-api";

type Context = { params: Promise<{ chatId: string; runId: string }> };

/** A plain chat's research run, by its chat (lib/tensor-research-api.ts); /api/tensor/research/:runId is the same. */
export async function GET(request: NextRequest, context: Context) {
  const { chatId, runId } = await context.params;
  return researchGet(request, runId, chatId);
}

export async function DELETE(request: NextRequest, context: Context) {
  const { chatId, runId } = await context.params;
  return researchDelete(request, runId, chatId);
}

export async function PUT(request: NextRequest, context: Context) {
  const { chatId, runId } = await context.params;
  return researchPut(request, runId, chatId);
}
