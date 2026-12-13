import { apiFailure, apiJson, authenticateApi, cloudConfig, readApiProject } from "@/lib/tensor-api";

type Context = { params: Promise<{ id: string }> };

/** GET /api/tensor/v1/projects/:id/variables — the project's environment variables. */
export async function GET(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const { readVariables } = await import("@/lib/tensor-cloud-tasks");
    return apiJson({ variables: await readVariables(session.admin, await cloudConfig(), task.id) });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * PUT /api/tensor/v1/projects/:id/variables — `{ variables: [{ name, value }] }`: replaces them all.
 * A project published as an app is given them at once.
 */
export async function PUT(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const { normalizeVariables } = await import("@/lib/tensor-cloud");
    const checked = normalizeVariables(body?.variables);
    if (!checked.ok) return apiJson({ error: { code: "bad_variables", message: checked.error } }, 400);
    const config = await cloudConfig();
    const { giveSiteVariables, readDeployment, writeVariables } = await import("@/lib/tensor-cloud-tasks");
    await writeVariables(session.admin, config, task, checked.variables);
    const deployment = await readDeployment(session.admin, task.id);
    let app: "updated" | "failed" | null = null;
    if (deployment?.kind === "app" && deployment.machine_id && deployment.published_at) {
      const given = await giveSiteVariables(config, deployment, deployment.machine_id, checked.variables);
      app = given.ok ? "updated" : "failed";
    }
    return apiJson({ variables: checked.variables, app });
  } catch (error) {
    return apiFailure(error);
  }
}
