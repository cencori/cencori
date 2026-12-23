import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { sendDueSummaries } from '@/lib/embedded/owner-alerts';
import { sendPlanReminders } from '@/lib/business/reminders';
import { sendTensorRenewalReminders } from '@/lib/tensor-renewal-reminders';
import { runRenewals } from '@/lib/tensor-renewals';
import { sendMorningBriefs } from '@/lib/studio/brief';
import { syncAllStores } from '@/lib/embedded/store-sync';
import { cronDisabled } from '@/lib/cron';

/**
 * Hourly: send each agent owner's morning summary and each business's
 * morning brief once it's 8am where they are, and each business plan's
 * reminders (ending soon, ended, stopped), renew each Tensor month that does so by
 * itself and remind the rest, and sync each connected online store's products.
 */
async function run(req: NextRequest) {
    const off = cronDisabled();
    if (off) return off;
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
        console.error('[Cron] Missing CRON_SECRET - refusing to send owner summaries');
        return NextResponse.json({ error: 'Server misconfiguration' }, { status: 503 });
    }
    if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
        console.error('[Cron] Unauthorized owner summary attempt');
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    try {
        const db = createAdminClient();
        // Renewals first: who renews by itself is not reminded to pay.
        const renewAndRemind = async () => {
            const renewals = await runRenewals(db).catch((error) => {
                console.error('[Cron] Tensor renewals failed:', error);
                return null;
            });
            // Unknown who renews: remind nobody this hour rather than ask someone to pay twice.
            if (!renewals) return { sent: 0, renewed: 0, failed: 0 };
            const { sent } = await sendTensorRenewalReminders(db, Date.now(), renewals.handled);
            return { sent, renewed: renewals.renewed, failed: renewals.failed };
        };
        const [result, reminders, briefs, stores, tensorRenewals] = await Promise.all([sendDueSummaries(db), sendPlanReminders(db), sendMorningBriefs(db), syncAllStores(db), renewAndRemind()]);
        return NextResponse.json({ success: true, ...result, plan_reminders: reminders.sent, tensor_renewal_reminders: tensorRenewals.sent, tensor_renewals: tensorRenewals.renewed, tensor_renewals_failed: tensorRenewals.failed, briefs, stores, timestamp: new Date().toISOString() });
    } catch (error) {
        console.error('[Cron] Error sending owner summaries:', error);
        return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
    }
}

export const maxDuration = 300;

export const GET = run;
export const POST = run;
