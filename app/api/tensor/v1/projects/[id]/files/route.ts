import { apiFailure, apiJson, authenticateApi, downloadApiProject, readApiProject, readUploads, uploadApiFiles } from "@/lib/tensor-api";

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

/**
 * POST /api/tensor/v1/projects/:id/files — puts files into the project (a logo, photos), replacing
 * any at the same paths. JSON `{ files: [{ path? | name?, url | data_base64 }] }` (a url is fetched
 * from Cencori: public https, up to 10 MB), or a multipart form of files (with an optional `path`
 * field naming the folder). Without a path a file goes in uploads/. Up to 20 files, 40 MB.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const files = await readUploads(request);
    return apiJson({ files: await uploadApiFiles(session, task, files) }, 201);
  } catch (error) {
    return apiFailure(error);
  }
}
