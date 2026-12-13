import { domainJson, removeDomain, verifyDomain } from "@/lib/tensor-api-domains";
import { apiFailure, apiJson, authenticateApi, cloudConfig, readApiProject } from "@/lib/tensor-api";

type Context = { params: Promise<{ id: string; domain: string }> };

/** POST /api/tensor/v1/projects/:id/domains/:domain — looks at the domain's DNS again (after setting it). */
export async function POST(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const { id, domain } = await context.params;
    const task = await readApiProject(session, id);
    const row = await verifyDomain(session.admin, await cloudConfig(), task, decodeURIComponent(domain).toLowerCase());
    return apiJson({ domain: domainJson(row) });
  } catch (error) {
    return apiFailure(error);
  }
}

/** DELETE /api/tensor/v1/projects/:id/domains/:domain — stops serving the site at that domain. */
export async function DELETE(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const { id, domain } = await context.params;
    const task = await readApiProject(session, id);
    await removeDomain(session.admin, await cloudConfig(), task, decodeURIComponent(domain));
    return apiJson({ removed: true });
  } catch (error) {
    return apiFailure(error);
  }
}
