/**
 * Answering WhatsApp messages: each customer number gets a conversation
 * (a session on the agent's published version, like a website visitor's),
 * and each message runs a turn through the regular turns endpoint.
 *
 * Customers often send several short messages in a row ("hi", "I want to
 * book", "for Saturday"). Turns on one session must not overlap, so messages
 * go into a per-customer queue in Redis; whoever holds the customer's lock
 * answers everything queued, as one turn, then checks for more.
 */

import { chargeWhatsAppMessages } from './whatsapp-billing';
import { NextRequest } from 'next/server';
import { createRedisClient, type RedisClient } from '@/lib/redis';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import type { SubscriptionTier } from '@/lib/entitlements';
import { decryptApiKey } from '@/lib/encryption';
import { mintClientToken } from '@/lib/embedded/client-tokens';
import { ensureWidgetInstallation } from '@/lib/embedded/widget';
import { addManualMessage, isOwnerActive, takeUnseenManualMessages } from '@/lib/studio/takeover';
import type { OwnerEcho } from '@/lib/channels/whatsapp';
import {
    channelAccessToken,
    downloadMedia,
    markReadAndTyping,
    patchChannelMetadata,
    sendText,
    type InboundMessage,
    type WhatsAppChannel,
} from './whatsapp';
import { withUsageMarkup } from '@/lib/billing/usage-markup';

type Admin = ReturnType<typeof createAdminClient>;

/** How long one customer's lock lasts if its holder dies mid-turn. */
const LOCK_SECONDS = 120;
/** A turn that takes longer than this gets an apology instead of hanging. */
const TURN_TIMEOUT_MS = 90_000;
/** Turns in one conversation before the next message starts a new one. */
const CONVERSATION_MAX_TURNS = 40;
/** A chat quiet this long starts over (Meta's own customer-service window is 24 hours). */
const CONVERSATION_IDLE_MS = 24 * 60 * 60_000;
/** Sent only when the conversation itself failed, so there are no words of its own to send. */
const FALLBACK_REPLY = 'Sorry, I couldn\'t answer that just now. Please try again in a moment.';
/** When the business's plan has no conversations left (or isn't active). */
const PLAN_CLOSED_REPLY = 'Sorry, we can\'t chat here right now. Please call or visit us directly.';
class PlanClosedError extends Error {}

/** Voice-note transcription models, in the order tried. */
const VOICE_MODELS = ['nova-3', 'whisper-1'];
const VOICE_ATTEMPT_TIMEOUT_MS = 15_000;

let redis: RedisClient | null | undefined;
function getRedis(): RedisClient | null {
    if (redis !== undefined) return redis;
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    redis = url && token ? createRedisClient({ url, token }) : null;
    return redis;
}

/** Meta retries deliveries; a message id is answered once. */
async function firstDelivery(messageId: string): Promise<boolean> {
    const client = getRedis();
    if (!client) return true;
    try {
        return (await client.set(`wa_seen:${messageId}`, 1, { nx: true, ex: 86_400 })) === 'OK';
    } catch {
        return true;
    }
}

/** `at`: when it arrived (ms); absent on items queued before it was recorded. */
interface Queued { id: string; text: string | null; audio?: string | null; media?: InboundMessage['media']; at?: number }

const queued = (m: InboundMessage): Queued => ({ id: m.id, text: m.text, audio: m.audio?.id ?? null, media: m.media ?? null, at: Date.now() });

/** A reply this long after the customer's message quotes it, since the chat may have moved on. */
const QUOTE_AFTER_MS = 60_000;

/**
 * The owner answered from the WhatsApp Business app on their phone: record it
 * in the conversation and pause the assistant there, exactly as if they had
 * stepped in from Studio (it hands back after 30 quiet minutes).
 */
export async function handleOwnerEchoes(db: Admin, channel: WhatsAppChannel, echoes: OwnerEcho[]): Promise<void> {
    for (const echo of echoes) {
        if (echo.phoneNumberId && echo.phoneNumberId !== channel.metadata.phone_number_id) continue;
        if (!await firstDelivery(`echo:${echo.id}`)) continue;
        const open = await openConversation(db, channel, echo.to);
        // A chat the owner started themselves has no conversation here yet: nothing to pause.
        if (open) await addManualMessage(db, open.id, { from: 'owner', text: echo.text });
    }
}

export async function handleInboundMessages(db: Admin, channel: WhatsAppChannel, messages: InboundMessage[]): Promise<void> {
    const fresh: InboundMessage[] = [];
    for (const message of messages) {
        if (message.phoneNumberId && message.phoneNumberId !== channel.metadata.phone_number_id) continue;
        if (await firstDelivery(message.id)) fresh.push(message);
    }
    if (fresh.length === 0) return;
    void patchChannelMetadata(db, channel, { last_message_at: new Date().toISOString() });

    // One customer at a time, in arrival order.
    const byCustomer = new Map<string, InboundMessage[]>();
    for (const message of fresh) byCustomer.set(message.from, [...(byCustomer.get(message.from) ?? []), message]);
    await Promise.all([...byCustomer.values()].map((list) => answerCustomer(db, channel, list)));
}

async function answerCustomer(db: Admin, channel: WhatsAppChannel, messages: InboundMessage[]): Promise<void> {
    const customer = messages[0].from;
    const name = messages.find((m) => m.name)?.name ?? null;
    const client = getRedis();
    if (!client) {
        await answer(db, channel, customer, name, messages.map(queued));
        return;
    }
    const queueKey = `wa_queue:${channel.id}:${customer}`;
    const lockKey = `wa_lock:${channel.id}:${customer}`;
    try {
        await client.rpush(queueKey, ...messages.map((m) => JSON.stringify(queued(m))));
        await client.expire(queueKey, 3_600);
    } catch {
        await answer(db, channel, customer, name, messages.map(queued));
        return;
    }
    // Hold the lock while anything is queued; a message that lands just as the
    // lock is let go is picked up by the re-check.
    for (let attempt = 0; attempt < 5; attempt++) {
        const locked = await client.set(lockKey, 1, { nx: true, ex: LOCK_SECONDS }).catch(() => null);
        if (locked !== 'OK') return;
        try {
            for (;;) {
                const raw = await client.lrange(queueKey, 0, -1);
                if (raw.length === 0) break;
                await client.ltrim(queueKey, raw.length, -1);
                const batch = raw.map((item) => (typeof item === 'string' ? JSON.parse(item) : item) as Queued);
                await client.expire(lockKey, LOCK_SECONDS);
                await answer(db, channel, customer, name, batch);
            }
        } finally {
            await client.del(lockKey).catch(() => undefined);
        }
        const left = await client.lrange(queueKey, 0, 0).catch(() => []);
        if (left.length === 0) return;
    }
}

/** Answer one or more queued messages from a customer with a single turn. */
async function answer(db: Admin, channel: WhatsAppChannel, customer: string, name: string | null, batch: Queued[]): Promise<void> {
    const organizationId = await organizationOf(db, channel.projectId);
    const token = channelAccessToken(channel, (value) => safeDecrypt(value, organizationId));
    if (!token) return;
    const last = batch[batch.length - 1];
    // Quote the customer's message only when it helps: they sent several, or the answer is slow.
    // In a quick back-and-forth a quote on every reply is just noise.
    const quoteOf = () => (batch.length > 1 || Date.now() - (last.at ?? Date.now()) > QUOTE_AFTER_MS ? last.id : undefined);
    // The owner stepped in (Studio): the assistant stays quiet in this chat.
    const open = await openConversation(db, channel, customer);
    const paused = !!open && isOwnerActive(open.metadata);
    if (!paused && batch.some((m) => m.text || m.audio || m.media)) void markReadAndTyping(channel, token, last.id);
    // Voice notes become text first; the agent sees them marked as such.
    const texts: string[] = [];
    const billing: Array<Promise<unknown>> = [];
    let unheard = 0;
    for (const message of batch) {
        if (message.text) texts.push(message.text);
        else if (message.audio) {
            const heard = await transcribeVoiceNote(db, channel, token, message.audio, billing, customer).catch((error) => {
                console.error('[whatsapp] voice note failed', error instanceof Error ? error.message : error);
                return null;
            });
            if (heard) texts.push(`[Voice note] ${heard}`);
            else unheard++;
        }
    }
    const media = batch.flatMap((message) => (message.media ? [message.media] : []));
    // The owner texting their own employee (a linked number, or the "Link 4831" that links it): answered
    // as their employee, from the owner's chat in Studio, never as a customer (lib/studio/owner-whatsapp.ts).
    // Pictures and documents they send go to Tensor's project when Tensor runs the business.
    if (texts.length || media.length) {
        const { answerOwnerOnWhatsApp } = await import('@/lib/studio/owner-whatsapp');
        const handled = await answerOwnerOnWhatsApp(db, channel, customer, texts, token, media).catch((error) => {
            console.error('[whatsapp] owner message failed', error instanceof Error ? error.message : error);
            return false;
        });
        if (handled) {
            await Promise.all(billing);
            return;
        }
    }
    // Each message a customer sent is charged once (keyed to Meta's message id).
    billing.push(chargeWhatsAppMessages({
        organizationId, projectId: channel.projectId, count: batch.length, direction: 'received', endUserId: `wa:${customer}`,
        reference: `whatsapp:in:${channel.id}:${batch.map((m) => m.id).join(',')}`.slice(0, 500),
    }));
    // A customer of the business: kept with when they last wrote (WhatsApp's 24 hours run from it).
    // "STOP" ends news from the business (lib/studio/broadcast.ts); "START" brings it back.
    await import('@/lib/studio/people')
        .then(async ({ notePerson, setOptedOut, stopOrStart }) => {
            await notePerson(db, channel.projectId, { phone: customer, name, source: 'whatsapp', wrote: true });
            const said = stopOrStart(texts.join(' '));
            if (said === 'stop') {
                await setOptedOut(db, channel.projectId, customer, true);
                texts.splice(0, texts.length, '[They replied STOP: they will get no more news or offers from the business; it is done. Confirm it in your own words, in a line.]');
            } else if (said === 'start') {
                await setOptedOut(db, channel.projectId, customer, false);
                texts.splice(0, texts.length, '[They replied START: they will get the business\'s news again; it is done. Confirm it in your own words, in a line.]');
            }
        })
        .catch((error) => console.error('[whatsapp] noting the person failed', error instanceof Error ? error.message : error));
    // A customer's picture or document: the assistant cannot see it, but it hears that it came and what its caption said.
    for (const item of media) {
        texts.push(`[They sent ${item.kind === 'image' ? 'a picture' : `a document${item.filename ? ` (${item.filename})` : ''}`}${item.caption ? ` with the caption: "${item.caption}"` : ''}. You can't see it: say so in your own words if it matters, and ask them to tell you what it shows.]`);
    }
    if (paused && open) {
        // Kept for the owner to read in Studio, and for the assistant once it's handed back.
        const said = texts.length ? texts : [unheard ? "[Sent a voice note that couldn't be heard]" : '[Sent something the assistant can\'t read]'];
        for (const text of said) await addManualMessage(db, open.id, { from: 'customer', text });
        await Promise.all(billing);
        return;
    }
    // Something it could not read: the conversation answers it in its own words, knowing what was said before.
    if (texts.length === 0) texts.push(unheard ? "[They sent a voice note that couldn't be heard. Ask them, in your own words, to send it again or type it.]" : "[They sent something you can't read, like a picture or a file. Say so in your own words and ask them to type what they need.]");

    let reply: string;
    try {
        // Back from a pause: the assistant first hears what the owner and the customer said.
        const missed = open ? await takeUnseenManualMessages(db, open.id).catch(() => null) : null;
        reply = await runTurn(db, channel, customer, name, missed ? `${missed}\n\n${texts.join('\n')}` : texts.join('\n'));
    } catch (error) {
        console.error('[whatsapp] turn failed', error instanceof Error ? error.message : error);
        reply = error instanceof PlanClosedError ? PLAN_CLOSED_REPLY : FALLBACK_REPLY;
    }
    if (!reply.trim()) return;
    try {
        const sent = await sendText(channel, token, customer, reply, quoteOf());
        billing.push(chargeWhatsAppMessages({
            organizationId, projectId: channel.projectId, count: sent, direction: 'sent', endUserId: `wa:${customer}`,
            reference: `whatsapp:out:${channel.id}:${last.id}`,
        }));
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Send failed';
        console.error('[whatsapp] send failed', message);
        await db.from('tool_connections').update({ last_error: message.slice(0, 300) }).eq('id', channel.id);
    }
    await Promise.all(billing);
}

/** The customer's current WhatsApp conversation with this number's agent, if one is open. */
async function openConversation(db: Admin, channel: WhatsAppChannel, customer: string): Promise<{ id: string; metadata: Record<string, unknown> | null } | null> {
    const { data } = await db.from('sessions').select('id, metadata')
        .eq('project_id', channel.projectId).eq('external_user_id', `wa:${customer}`).eq('status', 'active')
        .eq('metadata->>channel_id', channel.id)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return data ? { id: data.id as string, metadata: (data.metadata as Record<string, unknown> | null) ?? null } : null;
}

const orgCache = new Map<string, string>();
async function organizationOf(db: Admin, projectId: string): Promise<string> {
    const cached = orgCache.get(projectId);
    if (cached) return cached;
    const { data } = await db.from('projects').select('organization_id').eq('id', projectId).maybeSingle();
    const id = (data?.organization_id as string | undefined) ?? '';
    if (id) orgCache.set(projectId, id);
    return id;
}

function safeDecrypt(value: string, organizationId: string): string | null {
    try {
        return decryptApiKey(value, organizationId);
    } catch {
        return null;
    }
}

/**
 * A voice note as text, billed to the business like a transcription call
 * (per minute, from model_pricing). Null when it had no words.
 */
async function transcribeVoiceNote(db: Admin, channel: WhatsAppChannel, accessToken: string, mediaId: string, billing: Array<Promise<unknown>>, customer?: string | null): Promise<string | null> {
    return transcribeMedia(db, channel, await downloadMedia(channel, accessToken, mediaId), billing, customer);
}

/**
 * Billing goes on `billing` instead of being awaited, so the agent starts
 * answering as soon as the words are known; the caller waits for it after.
 */
export async function transcribeMedia(db: Admin, channel: WhatsAppChannel, media: { bytes: ArrayBuffer; mimeType: string }, billing: Array<Promise<unknown>>, customer?: string | null): Promise<string | null> {
    const organizationId = await organizationOf(db, channel.projectId);
    const { transcribeAudio } = await import('@/lib/audio/transcribe');
    const extension = media.mimeType.includes('mpeg') ? 'mp3' : media.mimeType.includes('mp4') || media.mimeType.includes('aac') ? 'm4a' : 'ogg';
    const ctx = { supabase: db, projectId: channel.projectId, organizationId } as Parameters<typeof transcribeAudio>[0];
    let lastError: unknown = null;
    for (const model of VOICE_MODELS) {
        try {
            const started = Date.now();
            // A stalled provider shouldn't keep a guest waiting: the next model gets a turn.
            const result = await Promise.race([
                transcribeAudio(ctx, { file: new File([media.bytes], `voice.${extension}`, { type: media.mimeType }), model }),
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${model} took too long`)), VOICE_ATTEMPT_TIMEOUT_MS)),
            ]);
            billing.push(meterTranscription(db, channel, organizationId, { ...result, latencyMs: Date.now() - started }, customer).catch((error) => {
                console.error('[whatsapp] transcription billing failed', error instanceof Error ? error.message : error);
            }));
            return result.text.trim() || null;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError;
}

async function meterTranscription(db: Admin, channel: WhatsAppChannel, organizationId: string, result: { model: string; provider: string; durationSeconds: number; usesByok?: boolean; latencyMs: number }, customer?: string | null): Promise<void> {
    const { getUsageUnitPricingFromDB } = await import('@/lib/providers/pricing');
    const pricing = await getUsageUnitPricingFromDB(result.provider, result.model, 'minutes');
    // Per minute, like the transcription endpoint; nothing to charge on the business's own key.
    const use = { ...result, providerCostUsd: result.usesByok ? 0 : (result.durationSeconds / 60) * pricing.unitPriceUsd };
    const requestId = crypto.randomUUID();
    let charged = use.providerCostUsd <= 0;
    // A business plan's price covers its voice notes too: nothing to take from credits.
    const { getOrganizationPlan } = await import('@/lib/business/plans');
    const planCovered = !charged && (await getOrganizationPlan(db as never, organizationId)).accountType === 'business';
    if (planCovered) charged = true;
    if (!charged) {
        const { data: org } = await db.from('organizations').select('subscription_tier').eq('id', organizationId).maybeSingle();
        const { chargeProjectUsageCredits } = await import('@/lib/project-credit-billing');
        charged = await chargeProjectUsageCredits(organizationId, (org?.subscription_tier as string | undefined) ?? 'free', use.providerCostUsd, 'audio/transcriptions', requestId).catch(() => false);
    }
    const charge = charged && !planCovered ? withUsageMarkup(use.providerCostUsd) : 0;
    const { error: insertError } = await db.from('ai_requests').insert({
        project_id: channel.projectId,
        environment: 'production',
        endpoint: 'audio/transcriptions',
        model: use.model,
        provider: use.provider,
        status: charged ? 'success' : 'error',
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
        latency_ms: use.latencyMs,
        cost_usd: charge,
        provider_cost_usd: use.providerCostUsd,
        cencori_charge_usd: charge,
        markup_percentage: 0,
        agent_id: channel.metadata.agent_id,
        request_id: requestId,
        request_payload: {},
        metadata: { source: 'whatsapp', channel_id: channel.id, duration_seconds: use.durationSeconds, ...(charged ? {} : { billing_reconciliation_required: true, reason: 'credit_deduction_failed' }) },
    });
    // The voice note's sender is the project's customer for this conversation (`wa:<number>`, as on its session).
    if (!insertError && charged && customer) {
        const { projectBillsEndUsers, meterEndUser, resellerCostBasisUsd } = await import('@/lib/end-user-billing');
        if (await projectBillsEndUsers(channel.projectId)) {
            meterEndUser({
                projectId: channel.projectId,
                externalUserId: `wa:${customer}`,
                ref: `req:${requestId}`,
                environment: 'production',
                kind: 'model',
                meter: 'audio/transcriptions',
                model: use.model,
                providerCostUsd: use.providerCostUsd,
                costBasisUsd: resellerCostBasisUsd({ providerUsd: use.providerCostUsd, cencoriChargeUsd: charge }),
            });
        }
    }
}

/** The customer's open conversation, or a new one. */
async function customerSession(db: Admin, channel: WhatsAppChannel, customer: string, name: string | null): Promise<{ sessionId: string; tenantId: string; installationId: string }> {
    const projectId = channel.projectId;
    const agentId = channel.metadata.agent_id;
    const [{ data: agent }, organizationId] = await Promise.all([
        db.from('agents').select('name').eq('project_id', projectId).eq('id', agentId).maybeSingle(),
        organizationOf(db, projectId),
    ]);
    const { data: org } = await db.from('organizations').select('subscription_tier').eq('id', organizationId).maybeSingle();
    const tier = ((org?.subscription_tier as string | undefined) || 'free') as SubscriptionTier;
    const installed = await ensureWidgetInstallation(db, { projectId, agentId, agentName: (agent?.name as string | undefined) ?? 'Agent', tier, audience: 'whatsapp' });
    if (!installed.ok) throw new Error(installed.message);

    const externalUserId = `wa:${customer}`;
    const { data: open } = await db.from('sessions').select('id, last_turn_number, updated_at')
        .eq('project_id', projectId).eq('installation_id', installed.installationId)
        .eq('external_user_id', externalUserId).eq('status', 'active')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (open) {
        // A long or long-quiet chat starts a fresh conversation, so history stays short and relevant.
        const stale = Date.now() - new Date(open.updated_at as string).getTime() > CONVERSATION_IDLE_MS;
        if ((open.last_turn_number as number) < CONVERSATION_MAX_TURNS && !stale) {
            return { sessionId: open.id as string, tenantId: installed.tenantId, installationId: installed.installationId };
        }
        await db.from('sessions').update({ status: 'completed' }).eq('id', open.id as string);
    }

    const { checkCustomRateLimit } = await import('@/lib/rate-limit');
    const perDay = await checkCustomRateLimit(`wa_day:${channel.id}`, channel.metadata.daily_session_cap, 86_400);
    if (!perDay.allowed) throw new Error('Daily conversation cap reached');
    // A business plan pays per conversation: count this one before it starts.
    const { consumeConversation } = await import('@/lib/business/plans');
    const counted = await consumeConversation(db as never, organizationId);
    if (!counted.ok) throw new PlanClosedError(counted.message);
    if (counted.mark) {
        // The runner already runs after the webhook has answered: send it inline.
        const [{ remindOwners }, { getOrganizationPlan }] = await Promise.all([import('@/lib/business/reminders'), import('@/lib/business/plans')]);
        await remindOwners(db as never, organizationId, await getOrganizationPlan(db as never, organizationId), counted.mark);
    }
    const { data: created, error } = await db.from('sessions').insert({
        project_id: projectId,
        organization_id: organizationId || null,
        status: 'active',
        agent_id: agentId,
        tenant_id: installed.tenantId,
        external_user_id: externalUserId,
        installation_id: installed.installationId,
        metadata: { source: 'whatsapp', channel_id: channel.id, customer_number: customer, customer_name: name },
    }).select('id').single();
    if (error || !created) throw new Error('Could not start the conversation');
    return { sessionId: created.id as string, tenantId: installed.tenantId, installationId: installed.installationId };
}

/** Run a turn through the turns endpoint and read the reply off its event stream. */
async function runTurn(db: Admin, channel: WhatsAppChannel, customer: string, name: string | null, input: string): Promise<string> {
    const session = await customerSession(db, channel, customer, name);
    const { token } = mintClientToken({
        projectId: channel.projectId,
        environment: 'production',
        tenantId: session.tenantId,
        externalUserId: `wa:${customer}`,
        installationIds: [session.installationId],
        permissions: ['sessions:turn'],
        sessionId: session.sessionId,
        expiresInSeconds: 300,
    });
    // Called in-process: the route does its own auth, limits, tools and billing.
    const { POST } = await import('@/app/api/v1/sessions/[id]/turns/route');
    const request = new NextRequest(`https://cencori.internal/api/v1/sessions/${session.sessionId}/turns`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'cencori-whatsapp' },
        body: JSON.stringify({ input }),
        signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
    });
    const response = await POST(request, { params: Promise.resolve({ id: session.sessionId }) });
    if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? `Turn failed (${response.status})`);
    }
    return readReply(response.body);
}

/** The reply text from a turn's server-sent events. */
export async function readReply(body: ReadableStream<Uint8Array>): Promise<string> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let reply = '';
    let failure: string | null = null;
    const handle = (chunk: string) => {
        let type = 'message';
        let data = '';
        for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) type = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data) return;
        try {
            const parsed = JSON.parse(data) as { delta?: unknown; output?: { error?: string } };
            if (type === 'output_text.delta' && typeof parsed.delta === 'string') reply += parsed.delta;
            else if (type === 'turn.failed') failure = parsed.output?.error ?? 'Turn failed';
            else if (type === 'turn.paused') failure = 'Turn needs approval';
        } catch {
            // skip malformed events
        }
    };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        parts.forEach(handle);
    }
    if (buffer.trim()) handle(buffer);
    if (!reply && failure) throw new Error(failure);
    return reply;
}
