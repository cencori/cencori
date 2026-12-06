import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, addGatewayHeaders, handleCorsPreFlight } from '@/lib/gateway-middleware';
import { embeddedError } from '@/lib/embedded/http';
import { CONNECTOR_COLUMNS, publicConnector } from '@/lib/connectors/catalog-view';
import crypto from 'crypto';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

/**
 * GET /v1/connectors — the connector catalog, a page at a time (it holds thousands).
 *
 * - `q`: matches the name or slug.
 * - `category`: one category, as listed on the connectors.
 * - `managed=true`: only connectors Cencori signs in for (no OAuth app of your own needed).
 * - `limit` (1–200, default 100) and `cursor` (the previous page's `next_cursor`).
 */
export async function GET(req: NextRequest) {
    const requestId = crypto.randomUUID();
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    if (validation.context.keyType !== 'secret') return addGatewayHeaders(embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId }), { requestId });

    const params = req.nextUrl.searchParams;
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(params.get('limit') ?? '', 10) || DEFAULT_LIMIT));
    // Only what a slug or name can hold: PostgREST's filter syntax (commas, brackets) stays out.
    const q = (params.get('q') ?? '').trim().replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 64);
    const category = (params.get('category') ?? '').trim().slice(0, 64);
    const cursor = (params.get('cursor') ?? '').trim().slice(0, 128);

    const supabase = createAdminClient();
    let query = supabase.from('connectors').select(CONNECTOR_COLUMNS).eq('status', 'active');
    if (q) query = query.or(`name.ilike.%${q}%,slug.ilike.%${q}%`);
    if (category) query = query.contains('categories', [category]);
    if (params.get('managed') === 'true') query = query.not('composio_toolkit', 'is', null);
    if (cursor) query = query.gt('slug', cursor);
    const { data, error } = await query.order('slug').limit(limit + 1);
    if (error) return addGatewayHeaders(embeddedError(500, 'invalid_request_error', error.message, { requestId }), { requestId });

    const rows = (data ?? []) as Record<string, unknown>[];
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? (page[page.length - 1]?.slug as string) ?? null : null;
    return addGatewayHeaders(NextResponse.json({ data: page.map(publicConnector), next_cursor: nextCursor }), { requestId });
}
