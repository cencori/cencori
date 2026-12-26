/**
 * /api/channels/whatsapp — the webhook of Cencori's own Meta app, for every
 * number a business connected through Embedded Signup ("Connect WhatsApp").
 *
 * GET  Meta's one-time check: echo `hub.challenge` when `hub.verify_token`
 *      is META_WEBHOOK_VERIFY_TOKEN.
 * POST Deliveries for all those numbers, signed with Cencori's app secret
 *      (META_APP_SECRET), routed to each number's agent by phone number id.
 *      Acknowledged at once; the replies are written after.
 *
 * Numbers on a business's own Meta app keep their per-channel webhook
 * (/api/channels/whatsapp/:channelId).
 */

import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { timingSafeEqual } from 'crypto';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { getManagedChannelByPhoneNumberId, parseInbound, parseOwnerEchoes, verifyWhatsAppSignature, type InboundMessage, type OwnerEcho } from '@/lib/channels/whatsapp';

export const maxDuration = 300;

/** Chats handed over from before come thousands to a delivery. */
const MAX_BODY_BYTES = 8_000_000;

function sameSecret(given: string | null, expected: string | undefined): boolean {
    if (!given || !expected) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: NextRequest) {
    const query = req.nextUrl.searchParams;
    if (query.get('hub.mode') !== 'subscribe' || !sameSecret(query.get('hub.verify_token'), process.env.META_WEBHOOK_VERIFY_TOKEN)) {
        return new NextResponse('Forbidden', { status: 403 });
    }
    return new NextResponse(query.get('hub.challenge') ?? '', { status: 200, headers: { 'Content-Type': 'text/plain' } });
}

export async function POST(req: NextRequest) {
    const secret = process.env.META_APP_SECRET;
    if (!secret) return new NextResponse(null, { status: 503 });
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 413 });
    if (!verifyWhatsAppSignature(raw, req.headers.get('x-hub-signature-256'), secret)) {
        return new NextResponse(null, { status: 401 });
    }

    let payload: unknown;
    try {
        payload = JSON.parse(raw);
    } catch {
        return new NextResponse(null, { status: 400 });
    }
    const db = createAdminClient();
    // Someone's own number, which Tensor looks after for them: kept and told to them, never answered here.
    const own = await import('@/lib/tensor-own-whatsapp').then(({ takeInDelivery }) => takeInDelivery(db, payload)).catch((error) => {
        console.error('[whatsapp] reading whose number failed', error instanceof Error ? error.message : error);
        return null;
    });
    if (own) waitUntil(own.after().catch((error) => console.error('[whatsapp] looking at someone\'s own messages failed', error instanceof Error ? error.message : error)));
    const theirs = ({ phoneNumberId }: { phoneNumberId: string }) => !own?.numbers.has(phoneNumberId);
    const messages = parseInbound(payload).filter(theirs);
    // Replies the owner sent from the WhatsApp Business app on their phone (coexistence).
    const echoes = parseOwnerEchoes(payload).filter(theirs);
    if (messages.length > 0 || echoes.length > 0) {
        waitUntil(route(messages, echoes).catch((error) => console.error('[whatsapp] delivery failed', error instanceof Error ? error.message : error)));
    }
    // Meta sends it again. Not when it was answered above: it would be answered twice.
    if (own?.failed || (!own && messages.length === 0)) return new NextResponse(null, { status: 500 });
    return NextResponse.json({ ok: true });
}

/** Each number's messages to its agent; numbers nobody connected (or turned off) are dropped. */
async function route(messages: InboundMessage[], echoes: OwnerEcho[]): Promise<void> {
    const db = createAdminClient();
    const numbers = new Set([...messages.map((m) => m.phoneNumberId), ...echoes.map((e) => e.phoneNumberId)]);
    const { handleInboundMessages, handleOwnerEchoes } = await import('@/lib/channels/whatsapp-runner');
    // Tensor's own number, shared by everyone: each message to the bot of whoever linked it.
    const shared = await import('@/lib/tensor-shared-whatsapp');
    const sharedNumber = await shared.liveSharedNumber(db);
    await Promise.all([...numbers].map(async (phoneNumberId) => {
        if (sharedNumber && phoneNumberId === sharedNumber.phoneNumberId) {
            const list = messages.filter((m) => m.phoneNumberId === phoneNumberId);
            if (list.length) await shared.handleSharedMessages(db, phoneNumberId, list);
            return;
        }
        const channel = await getManagedChannelByPhoneNumberId(db, phoneNumberId);
        if (!channel || !channel.metadata.enabled || channel.status !== 'active') return;
        await handleOwnerEchoes(db, channel, echoes.filter((e) => e.phoneNumberId === phoneNumberId));
        const list = messages.filter((m) => m.phoneNumberId === phoneNumberId);
        if (list.length) await handleInboundMessages(db, channel, list);
    }));
}
