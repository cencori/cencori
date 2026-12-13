import { apiFailure, apiJson, authenticateApi, cloudConfig, projectJson, publishApiProject, readApiProject, unpublishApiProject } from "@/lib/tensor-api";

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

/**
 * DELETE /api/tensor/v1/projects/:id/publish — takes the site down and keeps the project. Its
 * address is let go (another project may take it); its domains are kept for when it is published
 * again. An app's server and the data it kept are deleted.
 */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    await unpublishApiProject(session, task);
    return apiJson({ project: await projectJson(session.admin, await cloudConfig(), task) });
  } catch (error) {
    return apiFailure(error);
  }
}
