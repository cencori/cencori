import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { botProjects, chooseProject, type ProjectChoice } from "@/lib/tensor-bot-projects";
import { botsPreview, readBot } from "@/lib/tensor-bots";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };

/**
 * What a bot is working on, for the panel beside its conversation (lib/tensor-bot-projects.ts):
 *
 *   GET    what it is on, and what it can be put on (its own computer, their projects, their GitHub repositories)
 *   POST   { own: true } | { projectId } | { create: name } | { repository: GitHub id }: put it on one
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

function onJson(on: { taskId: string; name: string; own: boolean } | null) {
  return on ? { projectId: on.taskId, name: on.name, own: on.own } : null;
}

export async function GET(request: NextRequest, context: Context) {
  const asked = await bot(request, context);
  if ("error" in asked) return asked.error;
  const { githubRepositories } = await import("@/lib/tensor-github-work");
  const [{ current, projects }, github] = await Promise.all([
    botProjects(asked.session.admin, asked.found),
    githubRepositories(asked.session.admin, asked.session.user.id).catch(() => ({ connected: false, repositories: [] })),
  ]);
  return json({
    current: onJson(current),
    projects,
    // Their repositories with no project yet: choosing one makes it (a repository already made into
    // a project is among the projects).
    github: {
      connected: github.connected,
      repositories: github.repositories.filter((repo) => !repo.projectId).map((repo) => ({ id: repo.id, fullName: repo.fullName, private: repo.private })),
    },
  });
}

export async function POST(request: NextRequest, context: Context) {
  const asked = await bot(request, context);
  if ("error" in asked) return asked.error;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const choice: ProjectChoice | null =
    body?.own === true
      ? { own: true }
      : typeof body?.projectId === "string"
        ? { projectId: body.projectId }
        : typeof body?.create === "string"
          ? { create: body.create }
          : typeof body?.repository === "number"
            ? { repository: body.repository }
            : null;
  if (!choice) return json({ error: "Say which project." }, 400);
  const chosen = await chooseProject(asked.session.admin, asked.found, choice);
  if (!chosen.ok) return json({ error: chosen.error, ...(chosen.code ? { code: chosen.code } : {}) }, chosen.code === "plan_required" ? 402 : chosen.code ? 409 : 400);
  return json({ current: onJson(chosen.on) });
}
