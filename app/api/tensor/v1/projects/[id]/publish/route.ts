import { apiFailure, apiJson, authenticateApi, cloudConfig, projectJson, publishApiProject, readApiProject } from "@/lib/tensor-api";

export const maxDuration = 800;

/**
 * POST /api/tensor/v1/projects/:id/publish — `{ name? }`: builds the project and publishes it at
 * https://<name>.cencori.app (a site of files, or an app with its own server, as the project is),
 * without Tensor's badge. Without a name, where it is already published, or a name made from the
 * project's. Answers once it is live; a build can take a few minutes.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    await publishApiProject(session, task, body);
    const fresh = await readApiProject(session, task.id);
    return apiJson({ project: await projectJson(session.admin, await cloudConfig(), fresh) });
  } catch (error) {
    return apiFailure(error);
  }
}
