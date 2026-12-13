/**
 * GET /api/billing/usage-report?orgId=…   The billing period's usage as CSV,
 * one line per day, meter and source (API endpoint, project, API key, model or
 * app). Any member of the organization. See lib/billing/period-spend-view.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { getAuthUser } from "@/lib/auth/get-auth-user";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { createServerClient } from "@/lib/supabaseServer";
import { getPeriodRows, getPeriodState, getSourceNames } from "@/lib/billing/period-spend";
import { usageCsv } from "@/lib/billing/period-spend-view";

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(req: NextRequest) {
  const orgId = req.nextUrl.searchParams.get("orgId");
  if (!orgId) return fail("Choose an organization");
  const supabase = await createServerClient();
  const { data: { user }, error: userError } = await getAuthUser(supabase);
  if (userError || !user) return fail("Unauthorized", 401);

  const admin = createAdminClient();
  const { data: org } = await admin.from("organizations").select("id, slug, owner_id").eq("id", orgId).maybeSingle();
  if (!org) return fail("Organization not found", 404);
  if ((org as { owner_id: string }).owner_id !== user.id) {
    const { data: membership } = await admin
      .from("organization_members")
      .select("role")
      .eq("organization_id", orgId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!membership) return fail("Forbidden", 403);
  }

  const state = await getPeriodState(orgId, admin);
  const rows = state ? await getPeriodRows(orgId, state, true, admin) : null;
  if (!state || !rows) return fail("Could not read usage. Try again shortly.", 502);
  const names = await getSourceNames(rows, admin);
  const filename = `cencori-usage-${(org as { slug: string }).slug}-${state.period_key}.csv`;
  return new NextResponse(usageCsv(rows, names), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
