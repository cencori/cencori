import { addDomain, domainJson, listDomains } from "@/lib/tensor-api-domains";
import { apiFailure, apiJson, authenticateApi, cloudConfig, readApiProject } from "@/lib/tensor-api";

type Context = { params: Promise<{ id: string }> };

/** GET /api/tensor/v1/projects/:id/domains — the project's own domains and what each needs. */
export async function GET(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    return apiJson({ domains: (await listDomains(session.admin, task.id)).map(domainJson) });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * POST /api/tensor/v1/projects/:id/domains — `{ domain }`: serves the project's site at that
 * domain too. It is pending until its DNS points at Tensor (the `dns` in the answer says what to
 * set), then active; its certificate is made on its first visit.
 */
export async function POST(request: Request, context: Context) {
  try {
    const session = await authenticateApi(request);
    const task = await readApiProject(session, (await context.params).id);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const config = await cloudConfig();
    const { sitesDomainOf } = await import("@/lib/tensor-cloud-tasks");
    const row = await addDomain(session.admin, config, task, body?.domain, [await sitesDomainOf(config)]);
    return apiJson({ domain: domainJson(row) }, 201);
  } catch (error) {
    return apiFailure(error);
  }
}

