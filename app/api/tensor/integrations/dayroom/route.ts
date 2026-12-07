import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { dayroomCodeVerifier, readTensorCloudConfig, signDayroomState, supabaseCodeChallenge, tensorSiteOrigin, tensorSitePath } from "@/lib/tensor-cloud";
import {
  dayroomAuthorizeUrl,
  dayroomMe,
  dayroomRedirectUri,
  dayroomToken,
  disconnectDayroom,
  installationsOf,
  isDayroomId,
  markRevoked,
  readDayroomApp,
  readInstallation,
  retireOlderInstallations,
  type DayroomRoom,
} from "@/lib/tensor-dayroom";
import { linkRoom } from "@/lib/tensor-dayroom-inbox";

// Tensor in a person's Dayroom workspaces (lib/tensor-dayroom.ts).
//
//   GET     the address to connect at (?site= and ?path= say where on Tensor's site to come back
//           to), and the workspaces connected: their approved rooms, each with its project
//   PATCH   { installationId, roomId, taskId } sets the project a room works on (null: ask)
//   DELETE  ?installation=<id> removes Tensor from that workspace

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

export async function GET(request: NextRequest) {
  try {
    const session = await authenticateTensorBillingRequest(request);
    if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
    const config = readTensorCloudConfig();
    const app = readDayroomApp();
    if (!config || !app) return json({ available: false, installations: [], projects: [] });

    const site = tensorSiteOrigin(request.nextUrl.searchParams.get("site")) ?? "https://www.tensorade.app";
    const { state, nonce } = signDayroomState(
      { path: tensorSitePath(request.nextUrl.searchParams.get("path") ?? "/chat?account=connections"), site, userId: session.user.id },
      config.taskTokenSecret,
    );
    const authorizeUrl = dayroomAuthorizeUrl(app, {
      challenge: supabaseCodeChallenge(dayroomCodeVerifier(nonce, config.taskTokenSecret)),
      redirectUri: dayroomRedirectUri(site),
      state,
    });

    let installations = await installationsOf(session.admin, session.user.id);
    // One workspace is one connection. Two from before older ones were retired on connecting
    // again (callback/route.ts): the newest is kept, the older one's rooms' projects carried to it.
    const newest = new Map<string, string>();
    for (const installation of installations) newest.set(installation.workspace_id, installation.installation_id);
    if (newest.size < installations.length) {
      for (const [workspaceId, installationId] of newest) {
        await retireOlderInstallations(session.admin, config, app, { installationId, workspaceId }).catch((error) =>
          console.error("[Tensor Dayroom] Retiring an older installation failed", error),
        );
      }
      installations = await installationsOf(session.admin, session.user.id);
    }
    const computers = await (await import("@/lib/tensor-bot-computer")).botComputers(session.admin, session.user.id).catch(() => new Set<string>());
    const [projects, links] = await Promise.all([
      session.admin
        .from("tensor_cloud_tasks")
        .select("id, project_name, title")
        .eq("user_id", session.user.id)
        .neq("status", "deleted")
        .order("updated_at", { ascending: false })
        .limit(100),
      session.admin
        .from("tensor_dayroom_rooms")
        .select("installation_id, room_id, room_name, task_id")
        .in("installation_id", installations.map((installation) => installation.installation_id)),
    ]);
    if (projects.error) throw projects.error;
    if (links.error) throw links.error;
    const linked = ((links.data ?? []) as Array<{ installation_id: string; room_id: string; room_name: string | null; task_id: string | null }>);

    const workspaces = await Promise.all(
      installations.map(async (installation) => {
        // The approved rooms as Dayroom has them now; those Tensor has heard from when it cannot say.
        let rooms: DayroomRoom[] = linked
          .filter((row) => row.installation_id === installation.installation_id)
          .map((row) => ({ id: row.room_id, name: row.room_name }));
        let reachable = true;
        try {
          // Read-only on record: asked again, in case posting was turned on in Dayroom since.
          const readOnly = installation.scope !== null && !installation.scope.split(/\s+/).includes("agent:write");
          const token = await dayroomToken(session.admin, config, app, installation, fetch, readOnly);
          if (!token) return null;
          const me = await dayroomMe({ token, workspaceId: installation.workspace_id });
          if (me.rooms.length > 0) rooms = me.rooms;
        } catch {
          reachable = false;
        }
        return {
          // Posting is a separate switch on Dayroom's approval screen, off unless turned on.
          canPost: installation.scope ? installation.scope.split(/\s+/).includes("agent:write") : null,
          connectedAt: installation.created_at,
          installationId: installation.installation_id,
          reachable,
          rooms: rooms.map((room) => {
            const row = linked.find((one) => one.installation_id === installation.installation_id && one.room_id === room.id);
            return { id: room.id, name: room.name ?? row?.room_name ?? null, taskId: row?.task_id ?? null };
          }),
          workspaceId: installation.workspace_id,
          workspaceName: installation.workspace_name,
        };
      }),
    );

    return json({
      authorizeUrl,
      available: true,
      installations: workspaces.filter(Boolean),
      projects: ((projects.data ?? []) as Array<{ id: string; project_name: string | null; title: string | null }>)
        // A bot's own computer is not one of their projects.
        .filter((project) => !computers.has(project.id))
        .map((row) => ({ id: row.id, name: row.project_name || row.title || "" }))
        .filter((project) => project.name),
    });
  } catch (error) {
    console.error("[Tensor Dayroom] Reading Dayroom failed", error);
    return json({ error: "Tensor could not read your Dayroom connection. Try again shortly." }, 503);
  }
}

export async function PATCH(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const body = (await request.json().catch(() => null)) as { installationId?: unknown; roomId?: unknown; taskId?: unknown; roomName?: unknown } | null;
  if (!body || !isDayroomId(body.installationId) || !isDayroomId(body.roomId)) return json({ error: "That request is invalid." }, 400);
  if (body.taskId !== null && typeof body.taskId !== "string") return json({ error: "That request is invalid." }, 400);
  try {
    const installation = await readInstallation(session.admin, body.installationId);
    if (!installation || installation.user_id !== session.user.id || installation.status !== "active") {
      return json({ error: "That Dayroom workspace is not connected to your account." }, 404);
    }
    if (body.taskId) {
      const { data, error } = await session.admin
        .from("tensor_cloud_tasks")
        .select("id")
        .eq("id", body.taskId)
        .eq("user_id", session.user.id)
        .neq("status", "deleted")
        .maybeSingle();
      if (error) throw error;
      if (!data) return json({ error: "That project does not exist." }, 404);
    }
    await linkRoom(session.admin, {
      installationId: body.installationId,
      roomId: body.roomId,
      roomName: typeof body.roomName === "string" ? body.roomName.slice(0, 200) : undefined,
      taskId: body.taskId,
    });
    return json({ ok: true });
  } catch (error) {
    console.error("[Tensor Dayroom] Choosing a room's project failed", error);
    return json({ error: "Tensor could not save that. Try again shortly." }, 503);
  }
}

export async function DELETE(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const id = request.nextUrl.searchParams.get("installation");
  if (!isDayroomId(id)) return json({ error: "That request is invalid." }, 400);
  const config = readTensorCloudConfig();
  const app = readDayroomApp();
  try {
    const installation = await readInstallation(session.admin, id);
    if (!installation || installation.user_id !== session.user.id) return json({ error: "That Dayroom workspace is not connected to your account." }, 404);
    if (config && app && installation.status === "active") {
      // Removed on Dayroom's side too when it can be; here regardless, so nothing more is answered or paid for.
      const token = await dayroomToken(session.admin, config, app, installation).catch(() => null);
      if (token) await disconnectDayroom({ token, workspaceId: installation.workspace_id }).catch((error) => console.error("[Tensor Dayroom] Disconnecting on Dayroom failed", error));
    }
    await markRevoked(session.admin, id);
    return json({ disconnected: true });
  } catch (error) {
    console.error("[Tensor Dayroom] Disconnecting Dayroom failed", error);
    return json({ error: "Tensor could not disconnect Dayroom." }, 503);
  }
}
