import { apiFailure, authenticateApi, downloadApiProject, readApiProject } from "@/lib/tensor-api";

export const maxDuration = 300;

/** GET /api/tensor/v1/projects/:id/files — the project's code as a .tar.gz (without node_modules and build output). */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const archive = await downloadApiProject(session, task);
    const name = (task.project_name ?? "project").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 60) || "project";
    return new Response(new Uint8Array(archive), {
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${name}.tar.gz"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return apiFailure(error);
  }
}
