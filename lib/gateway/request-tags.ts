/**
 * What a caller says about a gateway request, for Observability: who the end user was, which
 * trace (conversation, task, job) the call belongs to, and free-form tags and metadata.
 *
 *   X-Cencori-User-Id     the end user (the body's OpenAI-style `user` wins when both are sent)
 *   X-Cencori-Trace-Id    groups calls into one trace in Observability → Traces
 *   X-Cencori-Trace-Name  a readable name for the trace (e.g. the chat's title)
 *   X-Cencori-Tags        comma-separated, e.g. "checkout,beta"
 *   X-Cencori-Metadata    a JSON object of string values, e.g. {"plan":"pro","region":"ng"}
 *
 * All optional, and never a reason to refuse a call: anything malformed or too long is dropped,
 * not rejected. They are labels the caller chose, so nothing reads them as identity or permission.
 */

export interface RequestTags {
    endUserId?: string;
    traceId?: string;
    traceName?: string;
    tags?: string[];
    attributes?: Record<string, string>;
}

export const REQUEST_TAG_HEADERS = [
    'X-Cencori-User-Id',
    'X-Cencori-Trace-Id',
    'X-Cencori-Trace-Name',
    'X-Cencori-Tags',
    'X-Cencori-Metadata',
] as const;

const MAX_USER = 256;
const MAX_TRACE_ID = 128;
const MAX_TRACE_NAME = 200;
const MAX_TAGS = 10;
const MAX_TAG = 64;
const MAX_ATTRIBUTES = 20;
const MAX_ATTRIBUTE_KEY = 64;
const MAX_ATTRIBUTE_VALUE = 256;
const MAX_METADATA_HEADER = 4096;

/** Trace ids are matched exactly and used in URLs: a conservative alphabet. */
const TRACE_ID = /^[A-Za-z0-9._:\/@-]+$/;
const TAG = /^[A-Za-z0-9._:\/ -]+$/;

const CONTROL = /[\u0000-\u001f\u007f]/g;

function clean(value: string | null | undefined, max: number): string | undefined {
    const trimmed = value?.replace(CONTROL, '').trim();
    return trimmed && trimmed.length <= max ? trimmed : undefined;
}

function readTags(value: string | null): string[] | undefined {
    if (!value) return undefined;
    const tags = [...new Set(
        value.split(',')
            .map((t) => t.trim().toLowerCase())
            .filter((t) => t && t.length <= MAX_TAG && TAG.test(t)),
    )].slice(0, MAX_TAGS);
    return tags.length ? tags : undefined;
}

function readAttributes(value: string | null): Record<string, string> | undefined {
    if (!value || value.length > MAX_METADATA_HEADER) return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        return undefined;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const out: Record<string, string> = {};
    for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
        if (Object.keys(out).length >= MAX_ATTRIBUTES) break;
        const k = clean(key, MAX_ATTRIBUTE_KEY);
        if (!k) continue;
        const v = typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : null;
        const cleaned = clean(v, MAX_ATTRIBUTE_VALUE);
        if (cleaned !== undefined) out[k] = cleaned;
    }
    return Object.keys(out).length ? out : undefined;
}

export function readRequestTags(headers: Headers): RequestTags {
    const traceId = clean(headers.get('x-cencori-trace-id'), MAX_TRACE_ID);
    const tags: RequestTags = {
        endUserId: clean(headers.get('x-cencori-user-id'), MAX_USER),
        traceId: traceId && TRACE_ID.test(traceId) ? traceId : undefined,
        traceName: clean(headers.get('x-cencori-trace-name'), MAX_TRACE_NAME),
        tags: readTags(headers.get('x-cencori-tags')),
        attributes: readAttributes(headers.get('x-cencori-metadata')),
    };
    for (const key of Object.keys(tags) as (keyof RequestTags)[]) {
        if (tags[key] === undefined) delete tags[key];
    }
    return tags;
}

/** What goes into ai_requests.metadata alongside the gateway's own keys. */
export function requestTagMetadata(tags: RequestTags | undefined): Record<string, unknown> {
    if (!tags) return {};
    return {
        ...(tags.tags ? { tags: tags.tags } : {}),
        ...(tags.attributes ? { attributes: tags.attributes } : {}),
        ...(tags.traceName ? { trace_name: tags.traceName } : {}),
    };
}
