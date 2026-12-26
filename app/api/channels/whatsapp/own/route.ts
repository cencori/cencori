/**
 * POST /api/channels/whatsapp/own { for }
 *
 * The button on /whatsapp-connect: gives the address to sign in with Meta, and
 * the cookie that ties what comes back to this browser (lib/tensor-own-whatsapp.ts).
 * Only from our own page: elsewhere it could be pressed for someone unseen.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { studioCallbackUrl } from '@/app/api/studio/whatsapp/shared';
import { PASS_COOKIE, startSignIn } from '@/lib/tensor-own-whatsapp';

export async function POST(req: NextRequest) {
    if (req.headers.get('sec-fetch-site') !== 'same-origin') return NextResponse.json({ error: 'Open the link from Tensor again.' }, { status: 403 });
    const body = await req.json().catch(() => null) as { for?: unknown } | null;
    const started = typeof body?.for === 'string' ? await startSignIn(body.for, studioCallbackUrl(req)) : null;
    if (!started) return NextResponse.json({ error: 'This link has expired. Ask Tensor for a new one.' }, { status: 400 });
    const response = NextResponse.json({ url: started.url });
    const host = (req.headers.get('host') ?? '').split(':')[0].toLowerCase();
    response.cookies.set(PASS_COOKIE, started.nonce, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 30 * 60,
        // Meta comes back to studio.cencori.com.
        ...(host === 'cencori.com' || host.endsWith('.cencori.com') ? { domain: '.cencori.com' } : {}),
    });
    return response;
}
