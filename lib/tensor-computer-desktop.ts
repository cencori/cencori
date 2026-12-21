import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { TensorCloudConfig } from "@/lib/tensor-cloud";
import { listTasks, type TensorCloudTask } from "@/lib/tensor-cloud-tasks";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * The desktop of Tensor's computer (cloud/sandbox/screen in the Tensor repo): a real desktop, whose
 * folder is /data/desktop. Each of the person's projects has a folder there, beside Documents,
 * Pictures and Downloads, so the computer shows what they have as any computer would. The folders
 * are kept in step here, when the screen is opened: made for projects that are new, removed (when
 * empty) for projects that are gone. Only folders made here are ever removed: `.projects` holds
 * one marker per folder made, and the desktop does not show it.
 */

const DESKTOP = "/data/desktop";

/** A project's name as a folder's: one line, no path in it, never hidden, not one of the home folders. */
export function folderName(name: string): string {
  const clean = name
    .replace(/[\u0000-\u001f\u007f/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 60)
    .trim();
  return ["Documents", "Pictures", "Downloads"].includes(clean) ? `${clean} (project)` : clean;
}

/** The folders the desktop should have for these projects: named for them, each once. */
export function desktopFolders(projects: Array<{ project_name: string | null }>): string[] {
  const names = new Set<string>();
  for (const project of projects) {
    const base = folderName(project.project_name ?? "");
    if (!base) continue;
    let name = base;
    for (let n = 2; names.has(name); n += 1) name = `${base} ${n}`;
    names.add(name);
  }
  return [...names];
}

/** The command that makes the desktop's project folders these, and no others of its own making. */
export function desktopScript(folders: string[]): string {
  const list = Buffer.from(folders.join("\n") + "\n", "utf8").toString("base64");
  return [
    `mkdir -p ${DESKTOP}/.projects && cd ${DESKTOP} || exit 0`,
    `list=$(mktemp); printf %s '${list}' | base64 -d >"$list"`,
    `while IFS= read -r name; do [ -n "$name" ] || continue; mkdir -p -- "$name" && : >".projects/$name"; done <"$list"`,
    // A project that is gone: its folder goes if nothing was put in it; one with files in it stays.
    `for mark in .projects/*; do [ -e "$mark" ] || continue; name=\${mark#.projects/}; grep -qxF -- "$name" "$list" || { rmdir -- "$name" 2>/dev/null; rm -f -- "$mark"; }; done`,
    `rm -f "$list"`,
  ].join("; ");
}

const syncing = new Set<string>();

/**
 * Puts the person's projects on their Tensor computer's desktop, as folders. Started when the
 * screen is opened and left to run: the computer is up by then (the screen's ticket was just made).
 */
export function syncDesktopNow(admin: Admin, config: TensorCloudConfig, computer: TensorCloudTask): void {
  if (!computer.machine_id || syncing.has(computer.id)) return;
  syncing.add(computer.id);
  void (async () => {
    const { reach, run } = await import("@/lib/tensor-computer-move");
    const projects = (await listTasks(admin, computer.user_id)).filter(
      (task) => (task.kind ?? "project") === "project" && !task.archived_at && !["failed", "deleted", "spare"].includes(task.status),
    );
    const client = await reach(config, computer, computer.machine_id!);
    try {
      const made = await run(client, desktopScript(desktopFolders(projects)), { full: true, timeoutMs: 30_000 });
      if (made.exitCode !== 0) console.error("[Tensor Desktop] Its folders could not be made", { task: computer.id, error: made.stderr.slice(-300) });
    } finally {
      client.close();
    }
  })()
    .catch((error: unknown) => console.error("[Tensor Desktop] Its folders could not be made", { task: computer.id, error: error instanceof Error ? error.message : String(error) }))
    .finally(() => syncing.delete(computer.id));
}
