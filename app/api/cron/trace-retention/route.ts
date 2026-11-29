import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { cronDisabled } from '@/lib/cron';
import { logRetentionDays } from '@/lib/entitlements';

/**
 * Deletes OpenTelemetry spans (trace_spans) older than their organization's plan keeps: the same
 * history depth the dashboard shows for request logs (lib/entitlements.ts LOG_RETENTION_RANGE),
 * Free 7 days, Pro 30, Team 90, Enterprise kept. Daily, from .github/workflows/external-cron-jobs.yml.
 *
 * Deletes in batches so no single statement holds the table for long, and stops before the
 * request would time out; whatever is left goes on the next run.
 */

const BATCH = 5000;
const TIME_BUDGET_MS = 50_000;

export const maxDuration = 60;

async function run(req: NextRequest) {
    const off = cronDisabled();
    if (off) return off;
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
        console.error('[Cron] Missing CRON_SECRET - refusing to purge trace spans');
        return NextResponse.json({ error: 'Server misconfiguration' }, { status: 503 });
    }
    if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createAdminClient();
    const days = logRetentionDays();
    const started = Date.now();
    let deleted = 0;
    let batches = 0;
    while (Date.now() - started < TIME_BUDGET_MS) {
        const { data, error } = await admin.rpc('purge_trace_spans', { p_days: days, p_limit: BATCH });
        if (error) {
            console.error('[Cron] Trace span retention failed:', error.message);
            return NextResponse.json({ success: false, deleted, error: error.message }, { status: 500 });
        }
        const removed = Number(data ?? 0);
        deleted += removed;
        batches++;
        if (removed < BATCH) break;
    }
    const finished = Date.now() - started < TIME_BUDGET_MS;
    console.log(`[Cron] Trace span retention: deleted ${deleted} span(s) in ${batches} batch(es)${finished ? '' : ', more left for the next run'}`);
    return NextResponse.json({ success: true, deleted, batches, finished, retention_days: days, timestamp: new Date().toISOString() });
}

export const GET = run;
export const POST = run;
