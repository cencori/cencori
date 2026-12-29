import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { runUsageBilling } from '@/lib/billing/usage-bills';
import { sendOverdueEmails } from '@/lib/billing/plan-overdue-emails';
import { cancelRetiredSubscriptions } from '@/lib/billing/retired-subscriptions';
import { cronDisabled } from '@/lib/cron';

/**
 * Hourly: bill organizations whose billing period turned over (on their
 * renewal day), retry failed charges that are due, check charges with no
 * outcome, warn 3 days before a pause and pause after 7 days unpaid.
 * See lib/billing/usage-bills.ts. Also emails organizations whose Pro is
 * overdue or paused (lib/billing/plan-overdue-emails.ts), and cancels card
 * subscriptions replaced by a naira payment (lib/billing/retired-subscriptions.ts).
 */
async function run(req: NextRequest) {
    const off = cronDisabled();
    if (off) return off;
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) return NextResponse.json({ error: 'Server misconfiguration' }, { status: 503 });
    if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const overdueEmails = await sendOverdueEmails(createAdminClient()).catch((error) => {
        console.error('[Cron] Overdue plan emails failed:', error);
        return { error: true };
    });
    const replacedSubscriptions = await cancelRetiredSubscriptions(createAdminClient()).catch((error) => {
        console.error('[Cron] Canceling replaced subscriptions failed:', error);
        return { error: true };
    });
    try {
        const result = await runUsageBilling(createAdminClient());
        return NextResponse.json({ success: true, ...result, overdueEmails, replacedSubscriptions, timestamp: new Date().toISOString() });
    } catch (error) {
        console.error('[Cron] Usage billing failed:', error);
        return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
    }
}

export const GET = run;
export const POST = run;
