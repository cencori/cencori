import { apiFailure, apiJson, authenticateApi, previewApiProject, readApiProject } from "@/lib/tensor-api";

export const maxDuration = 120;

/**
 * POST /api/tensor/v1/projects/:id/preview — starts the project's preview and answers its address
 * (`{ url }`): the project as it is now, before it is published, at a private link. An app with its
 * own server is installed and started there, so the first visit can take a little while. It stops
 * after ten minutes without a visit; ask again to start it again.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    return apiJson({ preview: await previewApiProject(session, task) });
  } catch (error) {
    return apiFailure(error);
  }
}
