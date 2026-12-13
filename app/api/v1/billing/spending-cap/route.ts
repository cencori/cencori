/**
 * GET /v1/billing/spending-cap   The organization's monthly spending cap and this month's spend.
 * PUT /v1/billing/spending-cap   { "cap_usd": 100 } sets the cap; null removes it.
 *
 * The cap bounds what the organization pays beyond its included usage in a month (Africa/Lagos
 * months). At 50, 80 and 100% its owners and admins get an email and every project's
 * `spending_cap.threshold` webhooks fire; at 100% paid calls return 403 `spending_cap_reached`
 * until the cap is raised or the month ends (lib/billing/spending-cap.ts). Secret key only.
 */
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError } from '@/lib/embedded/http';
import { getSpendingCapState, setSpendingCap, SPENDING_CAP_ALERT_LEVELS } from '@/lib/billing/spending-cap';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

async function read(organizationId: string) {
    const state = await getSpendingCapState(organizationId);
    const cap = state?.spending_cap_usd ?? null;
    const spend = state?.spend_usd ?? 0;
    return {
        object: 'spending_cap',
        cap_usd: cap,
        spend_usd: spend,
        period: state?.period ?? null,
        period_ends: state?.period_ends ?? null,
        cap_reached: cap !== null && spend >= cap,
        alert_levels_pct: SPENDING_CAP_ALERT_LEVELS,
        events: ['spending_cap.threshold'],
    };
}

export async function GET(req: NextRequest) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    return addGatewayHeaders(NextResponse.json(await read(validation.context.organizationId)), { requestId });
}

export async function PUT(req: NextRequest) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });
    const body = (await req.json().catch(() => null)) as { cap_usd?: unknown } | null;
    const cap = body?.cap_usd;
    if (!body || !('cap_usd' in body) || (cap !== null && (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0 || cap > 1_000_000))) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'cap_usd must be a number above 0 and up to 1000000, or null to remove the cap', { requestId }), { requestId });
    }
    const result = await setSpendingCap(validation.context.organizationId, cap === null ? null : Math.round((cap as number) * 100) / 100);
    if (!result.ok) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not save the spending cap', { requestId }), { requestId });
    return addGatewayHeaders(NextResponse.json(await read(validation.context.organizationId)), { requestId });
}
