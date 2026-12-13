import { chargePlatformUsage } from '@/lib/billing/platform-pricing';

interface BrowserJobLike {
    id?: unknown;
    organization_id?: unknown;
    project_id?: unknown;
    status?: unknown;
    started_at?: unknown;
    finished_at?: unknown;
}

/** Whole minutes a browser session ran, rounded up; at least 1 for a session that started. */
export function browserMinutes(startedAt: unknown, finishedAt: unknown, now: Date = new Date()): number {
    const start = typeof startedAt === 'string' || startedAt instanceof Date ? new Date(startedAt).getTime() : NaN;
    if (!Number.isFinite(start)) return 0;
    const endRaw = typeof finishedAt === 'string' || finishedAt instanceof Date ? new Date(finishedAt).getTime() : NaN;
    const end = Number.isFinite(endRaw) ? endRaw : now.getTime();
    return Math.max(1, Math.ceil(Math.max(0, end - start) / 60_000));
}

/**
 * Charge a finished browser session by the minute (web.browse). Only a completed
 * job is charged; a failed one is free. Safe to call more than once: the charge
 * is keyed to the job.
 */
export async function chargeBrowserJob(job: BrowserJobLike, now: Date = new Date()): Promise<number> {
    if (job.status !== 'completed' || !job.id || !job.organization_id) return 0;
    const minutes = browserMinutes(job.started_at, job.finished_at, now);
    if (!(minutes > 0)) return 0;
    return chargePlatformUsage({
        organizationId: String(job.organization_id),
        meter: 'web.browse',
        quantity: minutes,
        reference: `browse:${String(job.id)}`,
        endpoint: 'web/browse',
        projectId: job.project_id ? String(job.project_id) : null,
        now,
    });
}
