import { hasDirectZeroRetention, hasZeroRetention, retentionWarning } from '@/lib/providers/zero-retention';

/**
 * Projects with zero data retention on, as of their last request on this server.
 *
 * Set from the API key's project when a request is validated, which is always before anything about
 * that request is written. The functions that write text ask here, so a new caller of one of them
 * can't forget to.
 *
 * Covers requests to the API. Agents, memory and knowledge exist to remember, and still do.
 */
const projects = new Set<string>();

export function rememberZeroRetention(projectId: string, on: boolean): void {
    if (on) projects.add(projectId);
    else projects.delete(projectId);
}

export function keepsNoText(projectId: string): boolean {
    return projects.has(projectId);
}

/** hasZeroRetention, for this deployment: the ways through Vercel need its key. */
export function offersZeroRetention(provider: string, model: string): boolean {
    return hasDirectZeroRetention(provider, model)
        || (!!process.env.AI_GATEWAY_API_KEY?.trim() && hasZeroRetention(provider, model));
}

/**
 * Whether a zero-retention project's request may fall back to this provider. A request whose own
 * model keeps data has nothing to protect, so it may go anywhere.
 */
export function mayFallBackTo(params: {
    projectId: string;
    from: { provider: string; model: string; ownKey: boolean };
    to: { provider: string; model: string; ownKey: boolean };
}): boolean {
    if (!keepsNoText(params.projectId)) return true;
    const { from, to } = params;
    if (!from.ownKey && !offersZeroRetention(from.provider, from.model)) return true;
    // On the customer's own key, what the provider keeps is between the two of them.
    if (to.ownKey) return from.ownKey;
    return offersZeroRetention(to.provider, to.model);
}

export const RETENTION_HEADER = 'X-Cencori-Data-Retention';
export const RETENTION_WARNING_HEADER = 'X-Cencori-Data-Retention-Warning';

export type RetentionNotice = { status: 'zero' | 'provider_may_retain'; warning: string | null };

/** What a zero-retention project is told about the model that answered. Null for every other project. */
export function retentionNotice(projectId: string, provider: string, model: string, ownKey: boolean): RetentionNotice | null {
    if (!keepsNoText(projectId)) return null;
    if (!ownKey && offersZeroRetention(provider, model)) return { status: 'zero', warning: null };
    return { status: 'provider_may_retain', warning: retentionWarning(model, ownKey) };
}

/**
 * The notice for each request in flight, by request id: response headers are added in one place
 * (addGatewayHeaders), which knows the request and not the model. Bounded, since a request that
 * dies before answering never collects its own.
 */
const notices = new Map<string, { notice: RetentionNotice; settled: boolean }>();
const MAX_NOTICES = 10_000;

/** Until the model is known, say the less comfortable thing. */
export function expectRetentionNotice(requestId: string, projectId: string): void {
    if (!keepsNoText(projectId)) return;
    if (notices.size >= MAX_NOTICES) notices.delete(notices.keys().next().value as string);
    notices.set(requestId, {
        notice: { status: 'provider_may_retain', warning: 'The provider of this model may keep this request. Cencori has not kept it.' },
        settled: false,
    });
}

/** The first model named is the request's own; later log rows are lookups made for it. */
export function settleRetentionNotice(requestId: string, notice: RetentionNotice | null): void {
    const current = notices.get(requestId);
    if (!notice || !current || current.settled) return;
    notices.set(requestId, { notice, settled: true });
}

export function noticeFor(requestId: string): RetentionNotice | null {
    return notices.get(requestId)?.notice ?? null;
}

export function takeRetentionNotice(requestId: string): RetentionNotice | null {
    const notice = noticeFor(requestId);
    notices.delete(requestId);
    return notice;
}

export function setRetentionHeaders(headers: Headers, notice: RetentionNotice | null | undefined): void {
    if (!notice) return;
    headers.set(RETENTION_HEADER, notice.status);
    // Header values are Latin-1; a custom model's name need not be.
    if (notice.warning) headers.set(RETENTION_WARNING_HEADER, notice.warning.replace(/[^\x20-\x7e]/g, '?'));
}
