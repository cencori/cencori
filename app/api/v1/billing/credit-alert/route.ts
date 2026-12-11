/**
 * GET /v1/billing/credit-alert   The organization's credit balance and the level it's warned at.
 * PUT /v1/billing/credit-alert   { "level_usd": 5 } sets the level; 0 turns the warning off,
 *                                null goes back to the default.
 *
 * At or below the level, the organization's owners and admins get one email and every
 * project's `credits.low` webhooks fire (lib/billing/low-credit-alert.ts). Secret key only.
 */
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { embeddedError } from '@/lib/embedded/http';
import { DEFAULT_LOW_CREDIT_ALERT_USD, lowCreditAlertLevel } from '@/lib/billing/low-credit-alert';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

async function read(organizationId: string) {
    const { data } = await createAdminClient().from('organizations')
        .select('credits_balance, low_credit_alert_usd, low_credit_alert_sent_at')
        .eq('id', organizationId).maybeSingle();
    const row = data as { credits_balance?: number | string | null; low_credit_alert_usd?: number | string | null; low_credit_alert_sent_at?: string | null } | null;
    return {
        object: 'credit_alert',
        balance_usd: Math.round(Number(row?.credits_balance ?? 0) * 100) / 100,
        level_usd: lowCreditAlertLevel(row?.low_credit_alert_usd),
        is_default: row?.low_credit_alert_usd === null || row?.low_credit_alert_usd === undefined,
        default_level_usd: DEFAULT_LOW_CREDIT_ALERT_USD,
        last_alert_at: row?.low_credit_alert_sent_at ?? null,
        events: ['credits.low'],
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
    const body = (await req.json().catch(() => null)) as { level_usd?: unknown } | null;
    const level = body?.level_usd;
    if (!body || !('level_usd' in body) || (level !== null && (typeof level !== 'number' || !Number.isFinite(level) || level < 0 || level > 100_000))) {
        return addGatewayHeaders(embeddedError(400, 'invalid_request_error', 'level_usd must be a number from 0 to 100000, or null for the default', { requestId }), { requestId });
    }
    const { error } = await createAdminClient().from('organizations')
        // A new level re-arms the warning: it fires again if the balance is already below it.
        .update({ low_credit_alert_usd: level, low_credit_alert_sent_at: null } as never)
        .eq('id', validation.context.organizationId);
    if (error) return addGatewayHeaders(embeddedError(500, 'internal_error', 'Could not save the alert level', { requestId }), { requestId });
    return addGatewayHeaders(NextResponse.json(await read(validation.context.organizationId)), { requestId });
}
