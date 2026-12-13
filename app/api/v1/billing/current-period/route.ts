/**
 * GET /v1/billing/current-period   What usage has cost the organization so far in its billing period.
 *
 * The period runs from the organization's renewal day to the same day next
 * month (calendar months without a paid plan). Returns the total spent so far,
 * the projection at the current pace, each category with its meters and their
 * details (model, app), the same usage by API endpoint, project and API key,
 * and, with billing afterwards on, the unbilled amount and credit limit.
 * Secret key only. See lib/billing/period-spend.ts.
 */
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError } from '@/lib/embedded/http';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getPeriodSpend } from '@/lib/billing/period-spend';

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
    const spend = await getPeriodSpend(validation.context.organizationId, (org as { subscription_tier?: string } | null)?.subscription_tier, db);
    if (!spend) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not read this period\'s usage', { requestId }), { requestId });

    const source = (l: { id: string; label: string; amountUsd: number; events: number }) => ({ id: l.id || null, name: l.label, amount_usd: l.amountUsd, events: l.events });
    return addGatewayHeaders(NextResponse.json({
        object: 'billing_period',
        period: { key: spend.period.key, starts_at: spend.period.starts, ends_at: spend.period.ends, days_elapsed: spend.period.daysElapsed, days_in_period: spend.period.daysInPeriod },
        spent_usd: spend.spentUsd,
        total_usd: spend.totalUsd,
        included_usd: spend.includedUsd,
        included_allowance_usd: spend.includedAllowanceUsd,
        projected_spent_usd: spend.projectedSpentUsd,
        plan_usd: spend.planUsd,
        spending_cap_usd: spend.spendingCapUsd,
        billing_afterwards: spend.postpaid.enabled
            ? { unbilled_usd: spend.postpaid.unbilledUsd, credit_limit_usd: spend.postpaid.creditLimitUsd, paused: spend.postpaid.paused }
            : null,
        categories: spend.categories.map((c) => ({
            category: c.category,
            name: c.label,
            amount_usd: c.amountUsd,
            meters: c.meters.map((m) => ({
                meter: m.meter,
                name: m.label,
                unit: m.unit,
                quantity: m.quantity,
                amount_usd: m.amountUsd,
                details: m.details.map((d) => ({ name: d.detail, quantity: d.quantity, amount_usd: d.amountUsd })),
            })),
        })),
        by_endpoint: spend.byEndpoint.map(source),
        by_project: spend.byProject.map(source),
        by_api_key: spend.byApiKey.map(source),
    }), { requestId });
}
