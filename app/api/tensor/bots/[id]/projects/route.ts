import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { moveIn, projectsOn, type HostedProject } from "@/lib/tensor-bot-computer";
import { botsPreview, readBot } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };

/**
 * What is on a bot's computer (lib/tensor-bot-computer.ts), for the panel beside its conversation:
 *
 *   GET    its computer, the projects on it (each a folder), and the one the panel shows
 *   POST   { focus: projectId }: the panel shows that one; { create: name }: a new project,
 *          started as a folder on it (an upload goes into it from the page)
 */
async function bot(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return { error: json({ error: "Your Cencori session is invalid." }, 401) };
  if (!botsPreview(session.user)) return { error: json({ error: "Bots are not available on this account yet." }, 403) };
  const { id } = await context.params;
  const found = await readBot(session.admin, session.user.id, id).catch(() => null);
  if (!found) return { error: json({ error: "That bot was not found." }, 404) };
  return { session, found };
}

function projectJson(project: HostedProject) {
  return { projectId: project.id, name: project.name, folder: project.folder, repository: project.repository, branch: project.branch ?? null };
}

export async function GET(request: NextRequest, context: Context) {
  const asked = await bot(request, context);
  if ("error" in asked) return asked.error;
  const [projects, { data: machine }] = await Promise.all([
    projectsOn(asked.session.admin, asked.found),
    asked.found.task_id
      ? asked.session.admin.from("tensor_cloud_tasks").select("status").eq("id", asked.found.task_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const focus = projects.find((one) => one.id === asked.found.current_task_id) ?? projects[0] ?? null;
  // Whether its computer is awake, asleep (it sleeps with its memory kept), or on its way up.
  const status = (machine as { status: string } | null)?.status ?? null;
  const state = status === "ready" ? "awake" : status === "stopped" || status === "failed" ? "asleep" : status ? "booting" : "asleep";
  return json({ computer: asked.found.task_id, state, projects: projects.map(projectJson), focus: focus?.id ?? null });
}

export async function POST(request: NextRequest, context: Context) {
  const asked = await bot(request, context);
  if ("error" in asked) return asked.error;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { admin } = asked.session;
  if (typeof body?.focus === "string") {
    const on = await projectsOn(admin, asked.found);
    if (!on.some((one) => one.id === body.focus)) return json({ error: "That project is not on this bot's computer." }, 404);
    await admin.from("tensor_bots").update({ current_task_id: body.focus }).eq("id", asked.found.id);
    return json({ focus: body.focus });
  }
  if (typeof body?.create === "string") {
    const made = await moveIn(admin, asked.found, { create: body.create });
    if (!made.ok) return json({ error: made.error, ...(made.code ? { code: made.code } : {}) }, made.code === "plan_required" ? 402 : made.code ? 409 : 400);
    await admin.from("tensor_bots").update({ current_task_id: made.project.id }).eq("id", asked.found.id);
    return json({ project: projectJson(made.project) });
  }
  return json({ error: "Say which project." }, 400);
}
