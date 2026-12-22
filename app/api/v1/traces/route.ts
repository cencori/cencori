import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { gunzipSync, inflateSync } from 'zlib';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { extractCencoriApiKeyFromHeaders } from '@/lib/api-keys';
import { loadApiKeyConfig } from '@/lib/gateway-middleware';
import { checkRateLimit } from '@/lib/rate-limit';
import { decodeOtlpJson, decodeOtlpProtobuf, OtlpDecodeError, type OtlpSpan } from '@/lib/traces/otlp';
import { priceRows, spansToRows, storeRows } from '@/lib/traces/ingest';
import { reserveSpans } from '@/lib/traces/quota';
import { chargePlatformUsage, platformPricesLive } from '@/lib/billing/platform-pricing';

/**
 * POST /v1/traces: OpenTelemetry traces in (OTLP/HTTP, protobuf or JSON, optionally gzipped),
 * authenticated with a project's secret key. This is the endpoint every standard exporter sends
 * to when OTEL_EXPORTER_OTLP_ENDPOINT is https://api.cencori.com, so apps on any framework or
 * provider show up in Observability without routing their model calls through the gateway.
 *
 * Status codes follow the OTLP/HTTP spec, which exporters act on: 4xx are not retried (except
 * 429), 429 and 503 are, with Retry-After.
 */

export const runtime = 'nodejs';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_DECODED_BYTES = 32 * 1024 * 1024;
const MAX_SPANS = 5000;
/** Requests per minute per project. An exporter sends a batch every few seconds per process. */
const REQUESTS_PER_MINUTE = 600;

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Content-Encoding, Authorization, Cencori-Api-Key, CENCORI_API_KEY',
};

/** Plans whose spans over the monthly allowance are stored and charged, not refused. */
const PAID_TRACE_TIERS = new Set(['pro', 'team']);

export async function OPTIONS() {
    return new NextResponse(null, { status: 204, headers: { ...CORS, 'Access-Control-Max-Age': '86400' } });
}

function error(status: number, message: string, code: string, extra: Record<string, string> = {}) {
    return NextResponse.json({ error: message, code }, { status, headers: { ...CORS, ...extra } });
}

function varint(value: number): number[] {
    const out: number[] = [];
    let v = Math.max(0, Math.floor(value));
    while (v > 0x7f) {
        out.push((v & 0x7f) | 0x80);
        v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
}

/** ExportTraceServiceResponse: empty when everything was taken, else its partial_success. */
function success(protobuf: boolean, rejected: number, message: string | null) {
    const headers = { ...CORS, 'Content-Type': protobuf ? 'application/x-protobuf' : 'application/json' };
    if (!protobuf) {
        return new NextResponse(JSON.stringify(rejected ? { partialSuccess: { rejectedSpans: String(rejected), errorMessage: message ?? '' } } : {}), { status: 200, headers });
    }
    if (!rejected) return new NextResponse(new Uint8Array(0), { status: 200, headers });
    const text = Buffer.from(message ?? '', 'utf8');
    const inner = [0x08, ...varint(rejected), 0x12, ...varint(text.length), ...text];
    return new NextResponse(new Uint8Array([0x0a, ...varint(inner.length), ...inner]), { status: 200, headers });
}

function decompress(raw: Buffer, encoding: string | null): Buffer {
    const e = (encoding ?? '').trim().toLowerCase();
    if (!e || e === 'identity') return raw;
    if (e === 'gzip') return gunzipSync(raw, { maxOutputLength: MAX_DECODED_BYTES });
    if (e === 'deflate') return inflateSync(raw, { maxOutputLength: MAX_DECODED_BYTES });
    throw new UnsupportedEncoding(e);
}

class UnsupportedEncoding extends Error {}

export async function POST(req: NextRequest) {
    const requestId = crypto.randomUUID();

    const apiKey = extractCencoriApiKeyFromHeaders(req.headers);
    if (!apiKey) return error(401, 'Missing API key. Send Authorization: Bearer <your Cencori secret key>.', 'missing_api_key');

    const admin = createAdminClient();
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    const { data: key } = await loadApiKeyConfig(admin, keyHash);
    if (!key) return error(401, 'Invalid API key.', 'invalid_api_key');
    // A publishable key ships inside browsers and apps, where anyone can read it: it may not write.
    if (key.key_type === 'publishable') return error(403, 'Send traces with a secret key, not a publishable one.', 'publishable_key');
    const projectId = key.project_id as string;
    const organization = (key.projects as { organizations?: { id?: string; subscription_tier?: string | null } } | null)?.organizations;

    const limit = await checkRateLimit(projectId, { requestId, route: '/v1/traces' }, { limit: REQUESTS_PER_MINUTE, keySuffix: ':traces' });
    if (!limit.allowed) {
        const retryAfter = String(Math.max(1, Math.ceil((limit.reset - Date.now()) / 1000)));
        return limit.reason === 'backend_unavailable'
            ? error(503, 'Try again shortly.', 'rate_limit_unavailable', { 'Retry-After': '5' })
            : error(429, 'Too many trace exports. Batch spans or slow the exporter down.', 'rate_limit_exceeded', { 'Retry-After': retryAfter });
    }

    const contentType = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const protobuf = contentType === 'application/x-protobuf' || contentType === 'application/protobuf';
    if (!protobuf && contentType !== 'application/json') {
        return error(415, 'Send OTLP as application/x-protobuf or application/json.', 'unsupported_media_type');
    }

    const declared = Number(req.headers.get('content-length') ?? 0);
    if (declared > MAX_BODY_BYTES) return error(413, 'The export is too large. Send smaller batches.', 'payload_too_large');

    let spans: OtlpSpan[];
    try {
        const raw = Buffer.from(await req.arrayBuffer());
        if (raw.length > MAX_BODY_BYTES) return error(413, 'The export is too large. Send smaller batches.', 'payload_too_large');
        const body = decompress(raw, req.headers.get('content-encoding'));
        spans = protobuf ? decodeOtlpProtobuf(new Uint8Array(body)) : decodeOtlpJson(JSON.parse(body.toString('utf8')));
    } catch (e) {
        if (e instanceof UnsupportedEncoding) return error(415, `Content-Encoding ${e.message} is not supported; use gzip.`, 'unsupported_encoding');
        if (e instanceof RangeError) return error(413, 'The export is too large once decompressed. Send smaller batches.', 'payload_too_large');
        if (e instanceof OtlpDecodeError || e instanceof SyntaxError || (e as { code?: string })?.code?.startsWith?.('Z_')) {
            return error(400, 'The body is not a valid OTLP trace export.', 'invalid_otlp');
        }
        throw e;
    }

    if (spans.length > MAX_SPANS) return error(413, `At most ${MAX_SPANS} spans per export. Send smaller batches.`, 'too_many_spans');
    if (spans.length === 0) return success(protobuf, 0, null);

    const converted = spansToRows(spans, { projectId, apiKeyId: (key.id as string) ?? null });
    const invalid = converted.rejected;
    let rows = converted.rows;

    // The plan's monthly allowance. On a paid plan, once platform prices start, spans over it are
    // stored and charged (observability.traces). Otherwise they are refused as a partial success,
    // which exporters do not retry, rather than a 429 they would keep resending.
    let overQuota = 0;
    let billedOver = 0;
    let quotaMessage: string | null = null;
    if (rows.length && organization?.id) {
        const allowance = await reserveSpans(organization.id, organization.subscription_tier, rows.length);
        if (allowance.accepted < rows.length) {
            const over = rows.length - allowance.accepted;
            if (PAID_TRACE_TIERS.has(organization.subscription_tier ?? '') && platformPricesLive()) {
                billedOver = over;
            } else {
                overQuota = over;
                rows = rows.slice(0, allowance.accepted);
                quotaMessage = `Your plan's ${allowance.limit.toLocaleString('en-US')} spans this month are used up; ${overQuota} span(s) were not stored. `
                    + `The allowance resets ${allowance.resetsAt.slice(0, 10)}. Upgrade for more at https://cencori.com/pricing.`;
            }
        }
    }

    await priceRows(rows);
    const stored = await storeRows(admin, rows);
    if (stored.error) {
        console.error(`[Traces] Storing ${rows.length} spans for project ${projectId} failed (${requestId}): ${stored.error}`);
        return error(503, 'Cencori could not store these spans. The exporter will retry.', 'storage_unavailable', { 'Retry-After': '10' });
    }
    if (billedOver > 0 && organization?.id) {
        await chargePlatformUsage({
            organizationId: organization.id,
            meter: 'observability.traces',
            quantity: billedOver,
            reference: `traces:${requestId}`,
            endpoint: '/v1/traces',
            projectId,
            apiKeyId: (key.id as string) ?? null,
            tier: organization.subscription_tier ?? null,
        });
    }

    const messages = [
        invalid ? `${invalid} span(s) had an invalid trace id, span id or start time.` : null,
        quotaMessage,
    ].filter(Boolean);
    return success(protobuf, invalid + overQuota, messages.length ? messages.join(' ') : null);
}
