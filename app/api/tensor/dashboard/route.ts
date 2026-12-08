import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botsPreview } from "@/lib/tensor-bots";
import { chooseDashboard, cleanEvents, isDashboard, readDashboard, recordEvents } from "@/lib/tensor-dashboards";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

async function bodyOf(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Which of the two web dashboards they are on. */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ dashboard: "classic", canSwitch: false });
  return json({ dashboard: await readDashboard(session.admin, session.user.id), canSwitch: true });
}

/** Moves them to the other dashboard. */
export async function PUT(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ error: "Bots are not available on this account yet." }, 403);
  const body = await bodyOf(request);
  if (!isDashboard(body?.dashboard)) return json({ error: "That dashboard does not exist." }, 400);
  try {
    await chooseDashboard(session.admin, session.user.id, body.dashboard);
    return json({ dashboard: body.dashboard });
  } catch (error) {
    console.error("[Tensor Dashboards] Switching failed", error);
    return json({ error: "Tensor could not switch dashboards just now." }, 503);
  }
}

/** What happened on a dashboard, as the page reports it: pages opened, active minutes, messages. */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  if (!botsPreview(session.user)) return json({ recorded: 0 });
  const events = cleanEvents((await bodyOf(request))?.events);
  await recordEvents(session.admin, session.user.id, events);
  return json({ recorded: events.length });
}
