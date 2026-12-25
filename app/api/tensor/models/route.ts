import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { chooseModel, modelSetting } from "@/lib/tensor-models";

const json = (body: unknown, status = 200) => NextResponse.json(body, { headers: noStoreHeaders(), status });

/** The model Tensor answers them with: what there is to choose from, and what is chosen. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  try {
    return json(await modelSetting(session.admin, session.user.id));
  } catch (error) {
    console.error("[Tensor Models] Reading the setting failed", error);
    return json({ error: "The models could not be read just now." }, 503);
  }
}

export async function PATCH(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as { model?: unknown } | null;
  try {
    const chose = await chooseModel(session.admin, session.user.id, body?.model);
    return chose.ok ? json(await modelSetting(session.admin, session.user.id)) : json({ error: chose.error }, chose.status);
  } catch (error) {
    console.error("[Tensor Models] Changing the setting failed", error);
    return json({ error: "That could not be saved just now." }, 503);
  }
}
