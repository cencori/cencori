import { apiFailure, apiJson, authenticateApi, cloudConfig, deleteApiProject, listApiTurns, projectJson, readApiProject, turnJson } from "@/lib/tensor-api";

type Context = { params: Promise<{ id: string }> };

/** GET /api/tensor/v1/projects/:id — the project, its published site, and its latest turn. */
export async function GET(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const [project, turns] = await Promise.all([projectJson(session.admin, await cloudConfig(), task), listApiTurns(session, task.id, 1)]);
    return apiJson({ project: { ...project, latest_turn: turns[0] ? turnJson(turns[0]) : null } });
  } catch (error) {
    return apiFailure(error);
  }
}

/** DELETE /api/tensor/v1/projects/:id — the project, its machine and its published site, for good. */
export async function DELETE(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    await deleteApiProject(session, task);
    return apiJson({ deleted: true });
  } catch (error) {
    return apiFailure(error);
  }
}
