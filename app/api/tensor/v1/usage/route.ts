import { apiFailure, apiJson, authenticateApi, readApiUsage, summarizeApiUsage, type UsageGroup } from "@/lib/tensor-api";

const DAY = 24 * 60 * 60_000;

/**
 * GET /api/tensor/v1/usage — what the account's API projects cost, for billing its own users:
 * `?from=&to=` (ISO times; the last 30 days by default, at most 93 days), `?group_by=key|project|external_id`
 * (key by default). Turns' costs are counted by when the turn was asked for; a project's disk by the day.
 * `?key=mine` keeps only the projects of the key asking.
 */
export async function GET(request: Request) {
  try {
    const session = await authenticateApi(request);
    const params = new URL(request.url).searchParams;
    const to = params.get("to") ? new Date(params.get("to")!) : new Date();
    const from = params.get("from") ? new Date(params.get("from")!) : new Date(to.getTime() - 30 * DAY);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      return apiJson({ error: { code: "bad_range", message: "from and to must be ISO times, from before to." } }, 400);
    }
    if (to.getTime() - from.getTime() > 93 * DAY) {
      return apiJson({ error: { code: "bad_range", message: "Ask for at most 93 days at a time." } }, 400);
    }
    const by = (params.get("group_by") ?? "key") as UsageGroup;
    if (!["key", "project", "external_id"].includes(by)) {
      return apiJson({ error: { code: "bad_group", message: "group_by is key, project or external_id." } }, 400);
    }
    let rows = await readApiUsage(session.admin, session.userId, from, to);
    if (params.get("key") === "mine") rows = rows.filter((row) => row.api_key_id === session.key.id);
    const groups = await summarizeApiUsage(session.admin, session.userId, rows, by);
    const total = groups.reduce((sum, group) => sum + group.cost_usd, 0);
    return apiJson({
      from: from.toISOString(),
      to: to.toISOString(),
      group_by: by,
      currency: "usd",
      total_usd: Math.round(total * 1_000_000) / 1_000_000,
      usage: groups,
    });
  } catch (error) {
    return apiFailure(error);
  }
}
