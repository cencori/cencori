import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { withPrefix } from '@/lib/embedded/http';
import { isAllowedReturnUrl, returnUrlWith } from '@/lib/embedded/oauth';

/**
 * GET /api/v1/connections/managed/callback — where a managed connector's hosted sign-in sends the
 * browser back. No key: the nonce minted by /authorize for this attempt is the check. What the
 * account actually is (signed in or not) is asked of the provider, never read from the URL.
 */
export async function GET(req: NextRequest) {
    const connectionId = req.nextUrl.searchParams.get('connection') ?? '';
    const nonce = req.nextUrl.searchParams.get('nonce') ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(connectionId) || !/^[0-9a-f]{32}$/.test(nonce)) return page('This sign-in link is not valid.', 400);

    const supabase = createAdminClient();
    const { data: conn } = await supabase.from('tool_connections')
        .select('id, project_id, connector_slug, status, metadata, owner_type, tenant_id, external_user_id')
        .eq('id', connectionId).maybeSingle();
    const metadata = ((conn as { metadata?: Record<string, unknown> } | null)?.metadata ?? {}) as Record<string, unknown>;
    const managed = (metadata.managed ?? {}) as { toolkit?: string; account_id?: string; return_url?: string | null; nonce?: string };
    if (!conn || !managed.nonce || !sameText(managed.nonce, nonce) || !managed.account_id) {
        return page('This sign-in link has expired. Start connecting again.', 410);
    }

    const { connectionOwner } = await import('@/lib/embedded/managed-connectors');
    const { ownerAccount, connectionStatusOf } = await import('@/lib/integrations/composio');
    const row = conn as { id: string; project_id: string; connector_slug: string; status: string; owner_type?: string; tenant_id?: string | null; external_user_id?: string | null };
    let status: ReturnType<typeof connectionStatusOf>;
    try {
        status = connectionStatusOf(await ownerAccount(connectionOwner(row), managed.account_id));
    } catch {
        status = 'error';
    }
    const { nonce: _spent, return_url: returnUrl, ...kept } = managed;
    void _spent;
    await supabase.from('tool_connections').update({
        status,
        last_error: status === 'active' ? null : status === 'pending' ? 'Sign-in was not finished' : 'Sign-in did not complete',
        metadata: { ...metadata, managed: kept },
    }).eq('id', row.id);

    const publicId = withPrefix('con', row.id);
    if (status === 'active' && row.status !== 'active') {
        try {
            const { triggerWebhooks } = await import('@/lib/webhooks/trigger');
            await triggerWebhooks(row.project_id, 'connection.active' as never, { connection_id: publicId, connector: row.connector_slug });
        } catch {
            // The connection is active either way; GET /v1/connections/{id} is the source of truth.
        }
    }
    if (returnUrl && isAllowedReturnUrl(returnUrl)) {
        return NextResponse.redirect(returnUrlWith(returnUrl, status === 'active'
            ? { status: 'connected', connection_id: publicId }
            : { status: 'error', error: status === 'pending' ? 'sign_in_not_finished' : 'sign_in_failed', connection_id: publicId }), 302);
    }
    return status === 'active'
        ? page('Connected. You can close this window.', 200)
        : page('Signing in did not finish. Close this window and try again.', 400);
}

function sameText(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

/** A plain page for a browser with nowhere to go back to; it closes itself when it can. */
function page(message: string, status: number) {
    const safe = message.replace(/[<>&"]/g, '');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cencori</title>
<style>:root{color-scheme:light dark}body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;color:#666;background:#fff}@media (prefers-color-scheme:dark){body{background:#000;color:#999}}</style>
</head><body><p>${safe}</p>${status === 200 ? '<script>window.close();</script>' : ''}</body></html>`;
    return new NextResponse(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
