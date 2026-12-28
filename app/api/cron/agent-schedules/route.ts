import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { runDueSchedules } from '@/lib/embedded/run-schedules';
import { sweepExpiredRunPauses } from '@/lib/embedded/run-execution';
import { cronDisabled } from '@/lib/cron';
import { settleOpenVideos } from '@/lib/video/jobs';

/**
 * Every ten minutes: start the agent runs whose schedule is due (lib/embedded/run-schedules.ts),
 * settle videos nobody is watching any more (lib/video/jobs.ts), and carry on runs that waited a day for calls nobody answered (lib/embedded/run-pauses.ts).
 */
const TICK_BUDGET_MS = 240_000;
/** No new videos are checked after this. One already being checked can take two minutes more. */
const VIDEO_BUDGET_MS = 120_000;

async function run(req: NextRequest) {
    const off = cronDisabled();
    if (off) return off;
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) return NextResponse.json({ error: 'Server misconfiguration' }, { status: 503 });
    if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    try {
        // Beside the schedules, never before them: a slow video provider must not hold up agent runs.
        const settling = settleOpenVideos(createAdminClient(), Date.now() + VIDEO_BUDGET_MS).catch((error: unknown) => {
            console.error('[Cron] Settling videos failed', error instanceof Error ? error.message : error);
            return 0;
        });
        const result = await runDueSchedules(createAdminClient(), Date.now() + TICK_BUDGET_MS);
        const pauses = await sweepExpiredRunPauses(Date.now() + 30_000);
        // Agents' browsers nobody is using any more (a chat that went quiet): released and charged.
        const { sweepIdleBrowsers } = await import('@/lib/browser/agent-browser');
        const browsers = await sweepIdleBrowsers().catch((error: unknown) => {
            console.error('[Cron] Releasing idle browsers failed', error instanceof Error ? error.message : error);
            return 0;
        });
        return NextResponse.json({ success: true, ...result, expired_waits: pauses, released_browsers: browsers, settled_videos: await settling, timestamp: new Date().toISOString() });
    } catch (error) {
        console.error('[Cron] Agent schedules failed:', error);
        return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
    }
}

export const GET = run;
export const POST = run;
export const maxDuration = 300;
