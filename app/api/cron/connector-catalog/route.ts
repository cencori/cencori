import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { cronDisabled } from '@/lib/cron';

export const maxDuration = 60;

/** Once a day: the connector catalog in step with the apps Cencori can connect (catalog-sync.ts). */
async function run(req: NextRequest) {
    const off = cronDisabled();
    if (off) return off;
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
        console.error('[Cron] Missing CRON_SECRET - refusing to sync the connector catalog');
        return NextResponse.json({ error: 'Server misconfiguration' }, { status: 503 });
    }
    if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
        console.error('[Cron] Unauthorized connector catalog sync attempt');
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { composioConfigured } = await import('@/lib/integrations/composio');
    if (!composioConfigured()) return NextResponse.json({ skipped: 'managed connectors are not set up on this server' });
    try {
        const { syncManagedCatalog } = await import('@/lib/connectors/catalog-sync');
        return NextResponse.json({ ok: true, ...(await syncManagedCatalog(createAdminClient())) });
    } catch (error) {
        console.error('[Cron] Connector catalog sync failed', error instanceof Error ? error.message : error);
        return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'sync failed' }, { status: 500 });
    }
}

export const GET = run;
export const POST = run;
