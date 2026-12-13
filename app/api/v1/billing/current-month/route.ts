/**
 * GET /v1/billing/current-month   What usage has cost the organization so far this month.
 *
 * The running total, by service, what included usage paid, and where the month lands at
 * the current pace (null in its first day). Months are Lagos months, like included usage
 * and the spending cap. Secret key only. See lib/billing/month-spend.ts.
 */
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError } from '@/lib/embedded/http';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getMonthSpend } from '@/lib/billing/month-spend';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function GET(req: NextRequest) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });

    const db = createAdminClient();
    const { data: org } = await db.from('organizations').select('subscription_tier').eq('id', validation.context.organizationId).maybeSingle();
    const spend = await getMonthSpend(validation.context.organizationId, (org as { subscription_tier?: string } | null)?.subscription_tier, db);
    if (!spend) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not read this month\'s spend', { requestId }), { requestId });

    return addGatewayHeaders(NextResponse.json({
        object: 'billing_month',
        period: spend.period,
        total_usd: spend.totalUsd,
        included_usd: spend.includedUsd,
        included_allowance_usd: spend.includedAllowanceUsd,
        billable_usd: spend.billableUsd,
        projected_billable_usd: spend.projectedBillableUsd,
        projected_total_usd: spend.projectedTotalUsd,
        days_elapsed: spend.daysElapsed,
        days_in_month: spend.daysInMonth,
        services: spend.services.map((s) => ({ service: s.service, amount_usd: s.amountUsd, included_usd: s.includedUsd, charges: s.charges })),
    }), { requestId });
}
