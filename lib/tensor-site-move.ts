import "server-only";

import { randomBytes } from "node:crypto";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { gatewayHttpUrl, signDeployTicket, sitesFly, siteTokenSha256, type TensorCloudConfig } from "@/lib/tensor-cloud";
import { readCloudAccess, type TensorCloudDeployment } from "@/lib/tensor-cloud-tasks";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Moving published apps from a Fly machine each to the shared machines on Agent37
 * (lib/tensor-app-hosts.ts), one at a time.
 *
 * A move: the app is given a place; its Fly machine is started; there, the app is stopped and its
 * keeper held still, so nothing is written any more, and its code, data and variables are sent
 * straight to the shared machine, which counts them, starts the app and says so; then the gateway
 * sends visitors to it, and the deployment records it. A failure before that lets the app on Fly
 * carry on. The Fly machine and its disk are kept, stopped, for a week, then removed.
 *
 * Which move is TENSOR_MOVE_SITES: "all", or project ids while it is tried; unset, none.
 */

const DEPLOYMENTS = "tensor_cloud_deployments";
const SHARED_DISK = "agent37-disk";
/** Published this recently, it may be being published again: left for now. */
const QUIET_MS = 30 * 60_000;
/** A move that began this long ago and is not done (a server gone, a failure) is tried again. */
const RETRY_AFTER_MS = 6 * 60 * 60_000;
/** Publishing waits this long at most for a move under way. */
const HOLDS_MS = 20 * 60_000;
/** How long the files have to arrive and the app to start. */
const ARRIVE_MS = 10 * 60_000;
const KEEP_OLD_MS = 7 * 24 * 60 * 60_000;
/** The disk an app is given when its owner's plan no longer says: the most any plan has. */
const MOST_DISK_GB = 2;

export function siteMovesWanted(env: Record<string, string | undefined> = process.env): "all" | string[] {
  const value = env.TENSOR_MOVE_SITES?.trim() ?? "";
  if (value === "all") return "all";
  return value.split(",").map((one) => one.trim()).filter(Boolean);
}

/** Whether publishing this app should wait: it is being moved right now. */
export function isSiteMoving(deployment: Pick<TensorCloudDeployment, "moving_since" | "moved_at"> | null, now = Date.now()): boolean {
  if (!deployment?.moving_since) return false;
  const since = Date.parse(deployment.moving_since);
  return Number.isFinite(since) && now - since < HOLDS_MS;
}

/** The app's keeper on its Fly machine (cloud/site/agent.mjs in the Tensor repo). */
const FIND_KEEPER = `for p in /proc/[0-9]*; do [ "$(tr '\\0' ' ' < $p/cmdline 2>/dev/null)" = "node /opt/site/agent.mjs " ] && keeper=\${p#/proc/}; done`;
export const RESUME_SCRIPT = `keeper=; ${FIND_KEEPER}; [ -n "$keeper" ] && kill -CONT $keeper; rm -f /root/send.*; echo resumed`;

/**
 * Holds the app still and sends its files. It goes on by itself after answering, since the files
 * can take longer than a command may. Whatever goes wrong, and in any case after a while, the
 * keeper is let go, and it starts the app again. What opens the shared machine is kept in files
 * only root can read, never on a command line: the app's own user can see those.
 */
export function sendScript(input: { link: string; importToken: string; taskId: string }): string {
  const link = new URL(input.link);
  const at = `${link.origin}/_host/apps/${input.taskId}/import`;
  return `set -u; umask 077; mkdir -p /root; rm -f /root/send.*
cat > /root/send.open <<'END'
url = "${link.href}"
END
cat > /root/send.auth <<'END'
header = "authorization: Bearer ${input.importToken}"
END
cat > /root/send.sh <<'END'
keeper=; ${FIND_KEEPER}
[ -n "$keeper" ] || { echo "no keeper" > /root/send.said; exit 1; }
(sleep ${ARRIVE_MS / 1000 + 120}; kill -CONT $keeper) &
kill -STOP $keeper
app() { for p in /proc/[0-9]*; do [ "$(stat -c %U $p 2>/dev/null)" = app ] && echo \${p#/proc/}; done; }
for p in $(app); do kill -TERM $p; done; sleep 2
for p in $(app); do kill -KILL $p; done; sync
cd /data; set -- app; [ -e store ] && set -- "$@" store; [ -e env.json ] && set -- "$@" env.json
files=$(find "$@" | wc -l)
# The link gives a cookie the first time it is opened, which then opens the rest.
curl -sS -m 180 -o /dev/null -c /root/send.jar -K /root/send.open
tar --numeric-owner -czf - "$@" | curl -sS -f -m ${ARRIVE_MS / 1000} -b /root/send.jar -K /root/send.auth -T - "${at}?files=$files" > /root/send.said 2>&1 || kill -CONT $keeper
END
setsid sh /root/send.sh < /dev/null > /dev/null 2>&1 &
echo sending`;
}

export type SiteMoveResult = { ok: true; name: string; machineId: string; ms: number } | { ok: false; name?: string; error: string; skipped?: boolean };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tells the gateway which machine an app is on. Tried a few times: nothing else can. */
async function point(config: TensorCloudConfig, deployment: TensorCloudDeployment, machineId: string): Promise<string | null> {
  let said = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await pause(2_000 * attempt);
    const ticket = signDeployTicket(
      { userId: deployment.user_id, taskId: deployment.task_id, name: deployment.name, action: "move", machineId },
      config.ticketSecret,
    );
    try {
      const response = await fetch(`${gatewayHttpUrl(config.gatewayUrl)}/v1/sites/move?ticket=${encodeURIComponent(ticket)}`, {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) return null;
      said = `${response.status} ${(await response.text()).slice(0, 200)}`;
      if (response.status < 500) break;
    } catch (error) {
      said = error instanceof Error ? error.message : String(error);
    }
  }
  return `The gateway did not point visitors at it: ${said}`;
}

export async function moveSite(admin: Admin, config: TensorCloudConfig, taskId: string): Promise<SiteMoveResult> {
  const fly = sitesFly(config);
  const hosts = fly.hosts;
  if (!hosts) return { ok: false, error: "Agent37 is not set up here.", skipped: true };
  const startedAt = Date.now();
  const { data: claimed, error: claimError } = await admin
    .from(DEPLOYMENTS)
    .update({ moving_since: new Date(startedAt).toISOString() })
    .eq("task_id", taskId)
    .eq("kind", "app")
    .not("machine_id", "is", null)
    .not("machine_id", "like", "z37%")
    .not("published_at", "is", null)
    .lt("updated_at", new Date(startedAt - QUIET_MS).toISOString())
    .or(`moving_since.is.null,moving_since.lt.${new Date(startedAt - RETRY_AFTER_MS).toISOString()}`)
    .select("*")
    .maybeSingle();
  if (claimError) return { ok: false, error: claimError.message };
  if (!claimed) return { ok: false, error: "Not there to move.", skipped: true };
  const deployment = claimed as TensorCloudDeployment;
  const old = deployment.machine_id!;
  const { name } = deployment;
  const log = (step: string, extra: Record<string, unknown> = {}) =>
    console.info("[Tensor Site Move]", { name, step, seconds: Math.round((Date.now() - startedAt) / 1000), ...extra });
  let host: string | null = null;
  let held = false;
  let pointed = false;
  try {
    const before = await fly.get(old);
    if (!before.ok) throw new Error(`Its Fly machine could not be read (${before.status}): ${before.error}`);

    const importToken = randomBytes(24).toString("base64url");
    const diskGb = (await readCloudAccess(admin, deployment.user_id)).site?.volumeGb ?? MOST_DISK_GB;
    const placed = await hosts.place({ taskId, tokenSha256: siteTokenSha256(config.sandboxTokenSecret, taskId), diskGb, importToken });
    if (!placed.ok) throw new Error(`It could not be given a place (${placed.status}): ${placed.error}`);
    host = placed.value;
    log("placed", { host });

    if (before.value.state !== "started") {
      const started = await fly.start(old);
      if (!started.ok) throw new Error(`Its Fly machine could not be started (${started.status}): ${started.error}`);
      const up = await fly.waitFor(old, "started");
      if (!up.ok) throw new Error(`Its Fly machine did not start (${up.status}): ${up.error}`);
      await pause(3_000);
    }
    const link = await hosts.link(host, ARRIVE_MS / 1000 + 300);
    if (!link.ok) throw new Error(`The shared machine could not be opened to it (${link.status}): ${link.error}`);
    held = true;
    const sent = await fly.exec(old, sendScript({ link: link.value, importToken, taskId }));
    if (!sent.ok || !sent.value.stdout?.includes("sending")) {
      throw new Error(`Its files could not be sent: ${(sent.ok ? `${sent.value.stderr ?? ""}` : sent.error).slice(-300)}`);
    }
    log("sending");

    const deadline = Date.now() + ARRIVE_MS;
    for (;;) {
      await pause(3_000);
      const there = await hosts.read(host, taskId);
      if (there.ok && there.value.imported) {
        if (!there.value.imported.ok) throw new Error(`Its files did not arrive: ${there.value.imported.error}`);
        log("arrived", { files: there.value.imported.files });
        break;
      }
      if (Date.now() > deadline) {
        const said = await fly.exec(old, "cat /root/send.said");
        throw new Error(`Its files did not arrive in time: ${said.ok ? (said.value.stdout ?? "").slice(-300) : said.error}`);
      }
    }

    pointed = true;
    const trouble = await point(config, deployment, host);
    if (trouble) throw new Error(trouble);
    const { data: recorded, error: recordError } = await admin
      .from(DEPLOYMENTS)
      .update({
        machine_id: host,
        volume_id: SHARED_DISK,
        moved_from_machine_id: old,
        moved_from_volume_id: deployment.volume_id,
        moved_at: new Date().toISOString(),
        moving_since: null,
      })
      .eq("task_id", taskId)
      .eq("machine_id", old)
      .select("task_id")
      .maybeSingle();
    if (recordError || !recorded) throw new Error(`The move could not be recorded: ${recordError?.message ?? "it changed meanwhile"}`);
    const stopped = await fly.stop(old);
    if (!stopped.ok) console.error(`[Tensor Site Move] Stopping the old machine ${old} of ${name} failed (${stopped.status}): ${stopped.error}`);
    log("moved", { host, from: old });
    return { ok: true, name, machineId: host, ms: Date.now() - startedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Tensor Site Move] Failed; the app stays where it was", { name, error: message });
    // Visitors go back to Fly before the new copy goes. Not sure they did: both are left, and it says so.
    const back = pointed ? await point(config, deployment, old) : null;
    if (back) console.error("[Tensor Site Move] Look at this one by hand: visitors may be on either copy", { name, old, host, error: back });
    else {
      if (held) await fly.exec(old, RESUME_SCRIPT).catch(() => undefined);
      if (host) {
        const removed = await hosts.remove(host, taskId);
        if (!removed.ok) console.error(`[Tensor Site Move] The unused copy of ${name} was not removed from ${host}`, removed);
      }
    }
    // Left marked: tried again after a while, not every minute. Publishing it need not wait.
    await admin.from(DEPLOYMENTS).update({ moving_since: new Date(Date.now() - HOLDS_MS).toISOString() }).eq("task_id", taskId);
    return { ok: false, name, error: message };
  }
}

let moving = false;

/** Once a minute (lib/tensor-background-sweep.ts): one app is moved, and what was kept a week is removed. */
export async function moveSites(admin: Admin, config: TensorCloudConfig): Promise<SiteMoveResult | null> {
  await removeOldSites(admin, config);
  const wanted = siteMovesWanted();
  if (moving || !config.agent37 || (wanted !== "all" && wanted.length === 0)) return null;
  let query = admin
    .from(DEPLOYMENTS)
    .select("task_id")
    .eq("kind", "app")
    .not("machine_id", "is", null)
    .not("machine_id", "like", "z37%")
    .not("published_at", "is", null)
    .lt("updated_at", new Date(Date.now() - QUIET_MS).toISOString())
    .or(`moving_since.is.null,moving_since.lt.${new Date(Date.now() - RETRY_AFTER_MS).toISOString()}`)
    .limit(1);
  if (wanted !== "all") query = query.in("task_id", wanted);
  const { data, error } = await query;
  if (error) {
    console.error("[Tensor Site Move] Finding apps to move failed", error.message);
    return null;
  }
  const next = (data as { task_id: string }[] | null)?.[0];
  if (!next) return null;
  moving = true;
  try {
    return await moveSite(admin, config, next.task_id);
  } finally {
    moving = false;
  }
}

/** What apps that moved left on Fly, kept a week: removed. */
async function removeOldSites(admin: Admin, config: TensorCloudConfig): Promise<void> {
  const { data } = await admin
    .from(DEPLOYMENTS)
    .select("task_id, moved_from_machine_id, moved_from_volume_id")
    .or("moved_from_machine_id.not.is.null,moved_from_volume_id.not.is.null")
    .lt("moved_at", new Date(Date.now() - KEEP_OLD_MS).toISOString())
    .limit(5);
  const fly = sitesFly(config);
  for (const row of (data ?? []) as Pick<TensorCloudDeployment, "task_id" | "moved_from_machine_id" | "moved_from_volume_id">[]) {
    if (await removeLeftOnFly(fly, row)) {
      await admin.from(DEPLOYMENTS).update({ moved_from_machine_id: null, moved_from_volume_id: null }).eq("task_id", row.task_id);
    }
  }
}

/** Removes the Fly machine and disk an app left. True when they are gone. */
export async function removeLeftOnFly(
  fly: Pick<ReturnType<typeof sitesFly>, "destroy" | "destroyVolume">,
  row: Pick<TensorCloudDeployment, "task_id" | "moved_from_machine_id" | "moved_from_volume_id">,
): Promise<boolean> {
  for (const [id, remove] of [
    [row.moved_from_machine_id, (one: string) => fly.destroy(one)],
    [row.moved_from_volume_id, (one: string) => fly.destroyVolume(one)],
  ] as const) {
    if (!id) continue;
    const gone = await remove(id);
    if (!gone.ok && gone.status !== 404) {
      console.error(`[Tensor Site Move] Removing ${id}, left on Fly by task ${row.task_id}, failed (${gone.status}): ${gone.error}`);
      return false;
    }
  }
  return true;
}
