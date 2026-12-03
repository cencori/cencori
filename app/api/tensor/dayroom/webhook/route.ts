import { after, NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import { isDayroomId, readInstallation, webhookSecretOf } from "@/lib/tensor-dayroom";
import {
  dayroomVoice,
  receiveDayroomEvent,
  sweepDayroomInbox,
  takeUpRoomMessages,
  verifyDayroomSignature,
  type DayroomEvent,
} from "@/lib/tensor-dayroom-inbox";

/**
 * Dayroom's webhook: a new message in a room Tensor was approved for (lib/tensor-dayroom-inbox.ts).
 * Registered for each installation when it is connected, each with its own signing secret.
 * Dayroom wants a 2xx within ten seconds and sends again until it gets one, so the work happens
 * after the answer.
 */
export async function POST(request: NextRequest) {
  const cloud = readTensorCloudConfig();
  if (!cloud) return NextResponse.json({ error: "Not set up." }, { status: 503 });

  const raw = await request.text();
  let event: DayroomEvent;
  try {
    event = JSON.parse(raw) as DayroomEvent;
  } catch {
    return NextResponse.json({ error: "Invalid body." }, { status: 400 });
  }
  // Which installation it is for says which secret signed it; nothing is acted on before that.
  if (!isDayroomId(event?.installation_id)) return NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  const admin = createAdminClient();
  let installation;
  try {
    installation = await readInstallation(admin, event.installation_id);
  } catch (error) {
    console.error("[Tensor Dayroom] Reading an installation failed", error);
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }
  // Tensor was removed: there is nothing to do with it, and no point in Dayroom trying again.
  if (!installation || installation.status !== "active") return NextResponse.json({ ok: true });
  const secret = webhookSecretOf(cloud, installation);
  if (
    !secret ||
    !verifyDayroomSignature(secret, request.headers.get("dayroom-timestamp"), request.headers.get("dayroom-signature"), raw) ||
    event.id !== request.headers.get("dayroom-event-id") ||
    event.workspace_id !== installation.workspace_id
  ) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  try {
    const voice = dayroomVoice(admin, cloud);
    const received = await receiveDayroomEvent(admin, event, installation, voice);
    if (!received.kept) {
      console.log("[Tensor Dayroom] Not taken up", { event: event.id, type: event.type, why: received.why });
    } else if (received.taskId) {
      const taskId = received.taskId;
      after(() => takeUpRoomMessages(admin, cloud, taskId, { voice }).catch((error) => console.error("[Tensor Dayroom] Acting on messages failed", error)));
    } else if (received.later) {
      // A room with no project: Tensor answers now, and takes up the work if a project was chosen.
      const later = received.later;
      after(() =>
        later()
          .then((taskId) => (taskId ? takeUpRoomMessages(admin, cloud, taskId, { voice }) : null))
          .catch((error) => console.error("[Tensor Dayroom] Answering in a room failed", error)),
      );
    }
  } catch (error) {
    console.error("[Tensor Dayroom] Keeping a message failed", error);
    // Not kept: Dayroom sends it again.
    return NextResponse.json({ error: "Try again." }, { status: 503 });
  }
  after(() => sweepDayroomInbox(admin, cloud).catch(() => undefined));
  return NextResponse.json({ ok: true });
}
