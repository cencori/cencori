import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { dayroomCodeVerifier, readTensorCloudConfig, verifyDayroomState } from "@/lib/tensor-cloud";
import {
  DAYROOM_ORIGIN,
  DayroomError,
  dayroomMe,
  dayroomRedirectUri,
  dayroomWebhookUrl,
  exchangeDayroomCode,
  isDayroomId,
  readDayroomApp,
  readInstallation,
  registerDayroomWebhook,
  retireOlderInstallations,
  saveInstallation,
  saveWebhookSecret,
} from "@/lib/tensor-dayroom";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * The end of connecting Dayroom (lib/tensor-dayroom.ts). Dayroom returns the person to Tensor's
 * site (/integrations/dayroom/callback there), which posts what came back here, signed in as them:
 * `{ code, state, workspace_id, iss }`. The signed state says who set out; the session must be
 * that same person, so a link carrying someone else's state cannot tie a stranger's workspace to
 * their account, or their plan.
 *
 * Then Tensor's access is kept, and Dayroom is told where to send the rooms' new messages.
 */
export async function POST(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const config = readTensorCloudConfig();
  const app = readDayroomApp();
  if (!config || !app) return json({ error: "Dayroom is not available yet." }, 503);

  const body = (await request.json().catch(() => null)) as { code?: unknown; state?: unknown; workspace_id?: unknown; iss?: unknown } | null;
  const state = verifyDayroomState(body?.state, config.taskTokenSecret);
  if (!state) return json({ error: "That connection link has expired. Start again." }, 400);
  if (state.userId !== session.user.id) return json({ error: "That connection was started by another account." }, 403);
  if (body?.iss !== undefined && body.iss !== null && body.iss !== DAYROOM_ORIGIN) return json({ error: "That did not come from Dayroom." }, 400);
  if (typeof body?.code !== "string" || !body.code || body.code.length > 500 || !isDayroomId(body.workspace_id)) {
    return json({ error: "Dayroom did not finish connecting. Start again." }, 400);
  }

  try {
    const grant = await exchangeDayroomCode(app, {
      code: body.code,
      redirectUri: dayroomRedirectUri(state.site),
      verifier: dayroomCodeVerifier(state.nonce, config.taskTokenSecret),
      workspaceId: body.workspace_id,
    });
    const at = { token: grant.accessToken, workspaceId: grant.workspaceId };
    const me = await dayroomMe(at).catch(() => null);
    await saveInstallation(session.admin, config, session.user.id, grant, { agentId: me?.agentId ?? null, workspaceName: me?.workspaceName ?? null });

    // The approved rooms, by name, for choosing each one's project; a room already set up keeps its project.
    if (me && me.rooms.length > 0) {
      await session.admin.from("tensor_dayroom_rooms").upsert(
        me.rooms.map((room) => ({ installation_id: grant.installationId, room_id: room.id, room_name: room.name })),
        { ignoreDuplicates: true, onConflict: "installation_id,room_id" },
      );
    }

    // New messages, from now on. Without a public address (local development) there is no webhook.
    const url = dayroomWebhookUrl();
    let listening = false;
    if (url) {
      const installation = await readInstallation(session.admin, grant.installationId);
      if (installation) {
        const secret = await registerDayroomWebhook(at, url);
        await saveWebhookSecret(session.admin, config, installation, secret);
        listening = true;
      }
    }

    // Connected again: the earlier installation of this workspace goes, so Tensor is there once.
    await retireOlderInstallations(session.admin, config, app, grant).catch((error) =>
      console.error("[Tensor Dayroom] Retiring older installations failed", error),
    );
    return json({
      connected: true,
      installationId: grant.installationId,
      listening,
      path: state.path,
      rooms: me?.rooms.length ?? 0,
      workspaceName: me?.workspaceName ?? null,
    });
  } catch (error) {
    if (error instanceof DayroomError) {
      console.error("[Tensor Dayroom] Finishing a connection failed", error.status, error.message);
      if (error.status === 402) return json({ error: "Agents need a paid Dayroom workspace." }, 402);
      return json({ error: "Dayroom did not finish connecting. Start again." }, 400);
    }
    console.error("[Tensor Dayroom] Finishing a connection failed", error);
    return json({ error: "Tensor could not finish connecting Dayroom. Try again shortly." }, 503);
  }
}

/**
 * Dayroom returns people to Tensor's site, not here. This address is registered with Dayroom so
 * that the webhook may be on Cencori's origin; anyone who lands on it is sent to Tensor.
 */
export function GET() {
  return NextResponse.redirect("https://www.tensorade.app/chat?account=connections");
}
