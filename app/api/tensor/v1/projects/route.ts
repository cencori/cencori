import { apiFailure, apiJson, authenticateApi, cloudConfig, createApiProject, listApiProjects, projectJson } from "@/lib/tensor-api";

/** GET /api/tensor/v1/projects — the account's API projects, newest first (`?limit=`, `?before=<created_at>`, `?external_id=`). */
export async function GET(request: Request) {
  try {
    const session = await authenticateApi(request);
    const config = await cloudConfig();
    const params = new URL(request.url).searchParams;
    const limit = Math.max(1, Math.min(100, Number.parseInt(params.get("limit") ?? "", 10) || 50));
    const before = params.get("before");
    const tasks = await listApiProjects(session, {
      limit,
      before: before && !Number.isNaN(Date.parse(before)) ? before : null,
      externalId: params.get("external_id"),
    });
    const projects = await Promise.all(tasks.map((task) => projectJson(session.admin, config, task)));
    return apiJson({ projects, next_before: tasks.length === limit ? tasks[tasks.length - 1]!.created_at : null });
  } catch (error) {
    return apiFailure(error);
  }
}

/** POST /api/tensor/v1/projects — `{ name, repository_url?, repository_ref? }`: a new project, empty or from a public GitHub repository. */
export async function POST(request: Request) {
  try {
    const session = await authenticateApi(request);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return apiJson({ error: { code: "bad_request", message: "Send a JSON body." } }, 400);
    const task = await createApiProject(session, body);
    return apiJson({ project: await projectJson(session.admin, await cloudConfig(), task) }, 201);
  } catch (error) {
    return apiFailure(error);
  }
}
