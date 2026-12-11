import { NextResponse } from 'next/server';
import crypto from 'crypto';

/** Stable error envelope per PRD §10.5. */
export function embeddedError(
    status: number,
    code: string,
    message: string,
    opts: { requestId?: string; param?: string; type?: string; details?: Record<string, unknown> } = {},
) {
    return NextResponse.json(
        {
            error: {
                type: opts.type ?? 'invalid_request_error',
                code,
                message,
                request_id: opts.requestId ?? `req_${crypto.randomUUID().slice(0, 8)}`,
                ...(opts.param ? { param: opts.param } : {}),
                ...(opts.details ? { details: opts.details } : {}),
            },
        },
        { status },
    );
}

/**
 * 422 for a version that failed manifest or capability checks. Carries the
 * standard `error` envelope (so SDKs and generic clients surface a message)
 * alongside the top-level `valid`/`errors`/`warnings` fields older callers read.
 */
export function embeddedValidationFailure(
    requestId: string,
    errors: string[],
    extra: Record<string, unknown> = {},
) {
    const shown = errors.slice(0, 3).join('; ');
    const more = errors.length > 3 ? ` (+${errors.length - 3} more)` : '';
    return NextResponse.json(
        {
            ...extra,
            valid: false,
            errors,
            error: {
                type: 'invalid_request_error',
                code: 'validation_failed',
                message: errors.length > 0 ? `Version failed validation: ${shown}${more}` : 'Version failed validation',
                request_id: requestId,
                details: { errors },
            },
        },
        { status: 422 },
    );
}

export function getIdempotencyKey(headers: Headers): string | null {
    const v = headers.get('Idempotency-Key')?.trim();
    return v ? v : null;
}

export function parseCursorPagination(searchParams: URLSearchParams): { limit: number; cursor: string | null } {
    const raw = Number.parseInt(searchParams.get('limit') ?? '20', 10);
    const limit = Number.isFinite(raw) ? Math.min(100, Math.max(1, raw)) : 20;
    return { limit, cursor: searchParams.get('cursor') };
}

export function cursorPaginate<T extends { id: string }>(rows: T[], limit: number): { data: T[]; next_cursor: string | null } {
    if (rows.length <= limit) return { data: rows, next_cursor: null };
    return { data: rows.slice(0, limit), next_cursor: rows[limit - 1].id };
}

/** UUID passthrough that also accepts ten_/usr_/prc_/pms_/mcp_ prefixed aliases. */
export function dePrefixId(value: string): string {
    // Accept IDs emitted by the older double-separator serializers
    // (tenant/user historically, provider/sync via the trailing-underscore
    // prefix constants) while new responses emit canonical single-separator IDs.
    return value.replace(/^(ten__|usr__|prc__|pms__|mcp__|ten_|usr_|prc_|pms_|mcp_|ins_|ses_|run_|act_|kb_|src_|con_|sch_)/, '');
}

export function withPrefix(prefix: string, id: string): string {
    // Tolerate prefix constants with or without a trailing underscore
    // ('prc_' vs 'prc') and normalize double-prefixed inputs to single.
    const bare = prefix.replace(/_+$/, '');
    const stripped = dePrefixId(id);
    return `${bare}_${stripped}`;
}

/**
 * Control-plane authorization (blocker fix): only secret project keys
 * (`csk_*`, keyType `secret`) may call embedded management APIs. Rejects
 * publishable keys, agent keys, dashboard keys, and anything else.
 * Client-token (`ect_`) paths never reach this helper — they authenticate
 * through verified claims instead.
 */
export function requireSecretKey(
    context: { keyType?: string | null },
    requestId: string,
): NextResponse | null {
    if (context.keyType !== 'secret') {
        return embeddedError(403, 'secret_key_required', 'This operation requires a secret project key', { requestId });
    }
    return null;
}
