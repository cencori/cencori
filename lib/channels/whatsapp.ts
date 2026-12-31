/**
 * WhatsApp as a channel: customers message a business's WhatsApp number and
 * the business's agent replies, through the WhatsApp Cloud API.
 *
 * v1 is "bring your own Cloud API credentials": the business (or we, for a
 * pilot) creates a Meta app with WhatsApp, and pastes its phone number id,
 * access token and app secret; Cencori hands back a webhook URL and verify
 * token for the Meta app. Meta's Embedded Signup replaces the pasting once
 * Cencori is an approved Tech Provider.
 *
 * Each agent's channel is a project `tool_connections` row
 * (`connector_slug = 'whatsapp-channel'`): the access token in the encrypted
 * token column, the app secret encrypted in metadata. Conversations run like
 * the website widget's: the published version, one session per customer
 * number, through the regular session turns endpoint.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';
import { safeOutboundFetch } from '@/lib/security/outbound-url';
import { KAPSO_META_BASE } from '@/lib/channels/kapso';

type Admin = ReturnType<typeof createAdminClient>;

export const WHATSAPP_CHANNEL_SLUG = 'whatsapp-channel';
/** Meta retires a Graph API version two years after release; bump with the SDK version in the console. */
export const META_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v23.0';
const GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const GRAPH_TIMEOUT_MS = 15_000;
/** A file going up takes longer than a message. */
const MEDIA_TIMEOUT_MS = 60_000;
/** WhatsApp's text message limit; longer replies go out in parts. */
const WHATSAPP_TEXT_MAX = 4096;

export interface WhatsAppChannelMetadata {
    kind: 'whatsapp_channel';
    agent_id: string;
    phone_number_id: string;
    display_phone_number: string | null;
    verified_name: string | null;
    /** The business's own Meta app secret; null for a number connected through Cencori's app (Embedded Signup). */
    app_secret_encrypted: string | null;
    verify_token: string;
    /**
     * Connected through Embedded Signup: messages arrive on Cencori's shared
     * webhook, signed with Cencori's app secret, and are routed by phone number id.
     */
    managed?: boolean;
    waba_id?: string | null;
    /** The number also stays on the WhatsApp Business app (coexistence). */
    coexistence?: boolean;
    /**
     * Connected through Kapso's Meta app: webhooks arrive on
     * /api/channels/whatsapp/kapso and replies go through Kapso's Cloud API
     * proxy with Cencori's Kapso key (KAPSO_API_KEY). No token is stored.
     */
    provider?: 'kapso';
    kapso_customer_id?: string | null;
    /**
     * Cencori's system user was added to the business's WhatsApp account, so
     * replies use Cencori's permanent token (META_SYSTEM_USER_TOKEN) instead of
     * the signup token, which expires after 60 days.
     */
    system_user_assigned?: boolean;
    /** When the stored signup token stops working. */
    token_expires_at?: string | null;
    enabled: boolean;
    /** When Meta last completed the webhook check against our URL. */
    webhook_verified_at: string | null;
    /** When the last customer message arrived. */
    last_message_at: string | null;
    daily_session_cap: number;
}

export interface WhatsAppChannel {
    id: string;
    projectId: string;
    status: string;
    accessTokenEncrypted: string | null;
    metadata: WhatsAppChannelMetadata;
}

const COLUMNS = 'id, project_id, status, encrypted_access_ref, metadata';

function toChannel(row: Record<string, unknown> | null): WhatsAppChannel | null {
    const metadata = row?.metadata as WhatsAppChannelMetadata | undefined;
    if (!row || metadata?.kind !== 'whatsapp_channel') return null;
    return { id: row.id as string, projectId: row.project_id as string, status: row.status as string, accessTokenEncrypted: (row.encrypted_access_ref as string | null) ?? null, metadata };
}

export async function getChannelById(db: Admin, channelId: string): Promise<WhatsAppChannel | null> {
    if (!/^[0-9a-f-]{36}$/i.test(channelId)) return null;
    const { data } = await db.from('tool_connections').select(COLUMNS).eq('id', channelId).eq('connector_slug', WHATSAPP_CHANNEL_SLUG).maybeSingle();
    return toChannel(data as Record<string, unknown> | null);
}

/** A number connected through Embedded Signup, found by the id Meta puts on each delivery. */
export async function getManagedChannelByPhoneNumberId(db: Admin, phoneNumberId: string): Promise<WhatsAppChannel | null> {
    if (!/^\d{5,25}$/.test(phoneNumberId)) return null;
    const { data } = await db.from('tool_connections').select(COLUMNS)
        .eq('connector_slug', WHATSAPP_CHANNEL_SLUG).eq('metadata->>phone_number_id', phoneNumberId).eq('metadata->>managed', 'true')
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
    const channel = toChannel(data as Record<string, unknown> | null);
    // Kapso numbers only take deliveries from Kapso's webhook.
    return channel?.metadata.provider === 'kapso' ? null : channel;
}

/** A number connected through Kapso, found by the phone number id on each forwarded delivery. */
export async function getKapsoChannelByPhoneNumberId(db: Admin, phoneNumberId: string): Promise<WhatsAppChannel | null> {
    if (!/^\d{5,25}$/.test(phoneNumberId)) return null;
    const { data } = await db.from('tool_connections').select(COLUMNS)
        .eq('connector_slug', WHATSAPP_CHANNEL_SLUG).eq('metadata->>phone_number_id', phoneNumberId).eq('metadata->>provider', 'kapso')
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
    return toChannel(data as Record<string, unknown> | null);
}

export async function getAgentChannel(db: Admin, projectId: string, agentId: string): Promise<WhatsAppChannel | null> {
    const { data } = await db.from('tool_connections').select(COLUMNS)
        .eq('project_id', projectId).eq('connector_slug', WHATSAPP_CHANNEL_SLUG).eq('metadata->>agent_id', agentId)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return toChannel(data as Record<string, unknown> | null);
}

/** What the console may see: no token, no secret. */
/** The project's connected WhatsApp number with a business account, if any (for its catalog). */
export async function getProjectChannel(db: Admin, projectId: string): Promise<WhatsAppChannel | null> {
    const { data } = await db.from('tool_connections').select(COLUMNS)
        .eq('project_id', projectId).eq('connector_slug', WHATSAPP_CHANNEL_SLUG).not('metadata->>waba_id', 'is', null)
        .order('created_at', { ascending: true }).limit(1).maybeSingle();
    return toChannel(data as Record<string, unknown> | null);
}

export function publicChannel(channel: WhatsAppChannel, webhookUrl: string) {
    const m = channel.metadata;
    return {
        id: channel.id,
        phone_number_id: m.phone_number_id,
        display_phone_number: m.display_phone_number,
        verified_name: m.verified_name,
        enabled: m.enabled,
        managed: !!m.managed,
        coexistence: !!m.coexistence,
        provider: m.provider ?? 'meta',
        // Numbers connected through Cencori's app need no webhook set-up of their own.
        webhook_url: m.managed ? null : webhookUrl,
        verify_token: m.managed ? null : m.verify_token,
        webhook_verified: !!m.managed || !!m.webhook_verified_at,
        last_message_at: m.last_message_at,
        daily_session_cap: m.daily_session_cap,
    };
}

/** Meta's Graph API, or Kapso's copy of it (same paths, Kapso key) for numbers connected through Kapso. */
type Via = 'meta' | 'kapso';
const viaOf = (channel: WhatsAppChannel): Via => (channel.metadata.provider === 'kapso' ? 'kapso' : 'meta');

async function graph<T>(method: string, path: string, token: string, body?: unknown, via: Via = 'meta'): Promise<T> {
    const response = await safeOutboundFetch(`${via === 'kapso' ? KAPSO_META_BASE : GRAPH}${path}`, {
        method,
        headers: { ...(via === 'kapso' ? { 'X-API-Key': token } : { Authorization: `Bearer ${token}` }), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
    const json = await response.json().catch(() => null) as (T & { error?: { message?: string; code?: number; error_data?: { details?: string } } }) | null;
    if (!response.ok) throw Object.assign(new Error(json?.error?.message ?? `WhatsApp request failed (${response.status})`), { status: response.status, code: json?.error?.code, details: json?.error?.error_data?.details });
    return json as T;
}

/** Check the credentials against Meta and read the number's details. */
export async function lookupPhoneNumber(phoneNumberId: string, accessToken: string): Promise<{ displayPhoneNumber: string | null; verifiedName: string | null }> {
    const info = await graph<{ display_phone_number?: string; verified_name?: string }>('GET', `/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`, accessToken);
    return { displayPhoneNumber: info.display_phone_number ?? null, verifiedName: info.verified_name ?? null };
}

/**
 * Create or update an agent's channel from what the console sends. A blank
 * token or secret keeps the stored one, so editing the number doesn't mean
 * re-pasting secrets.
 */
export async function saveChannel(
    db: Admin,
    opts: {
        projectId: string;
        organizationId: string;
        agentId: string;
        existing: WhatsAppChannel | null;
        phoneNumberId: string;
        accessToken?: string;
        appSecret?: string;
        enabled?: boolean;
        dailySessionCap?: number;
    },
): Promise<{ ok: true; channel: WhatsAppChannel } | { ok: false; status: number; message: string }> {
    const phoneNumberId = opts.phoneNumberId.trim();
    if (!/^\d{5,25}$/.test(phoneNumberId)) return { ok: false, status: 400, message: 'The phone number ID is the long number from WhatsApp → API Setup in your Meta app (not the phone number itself).' };
    const token = opts.accessToken?.trim() || (opts.existing?.accessTokenEncrypted ? decryptApiKey(opts.existing.accessTokenEncrypted, opts.organizationId) : '');
    if (!token) return { ok: false, status: 400, message: 'Paste the access token for this number.' };
    const secretEncrypted = opts.appSecret?.trim() ? encryptApiKey(opts.appSecret.trim(), opts.organizationId) : opts.existing?.metadata.app_secret_encrypted;
    if (!secretEncrypted) return { ok: false, status: 400, message: 'Paste the app secret (Meta app → App settings → Basic), so Cencori can check messages really come from Meta.' };

    let details: { displayPhoneNumber: string | null; verifiedName: string | null };
    try {
        details = await lookupPhoneNumber(phoneNumberId, token);
    } catch (error) {
        const { status, code } = error as { status?: number; code?: number };
        return { ok: false, status: 422, message: status === 401 || code === 190 ? 'Meta didn\'t accept that access token.' : `Meta couldn't find that phone number ID with this token: ${error instanceof Error ? error.message : 'unknown error'}` };
    }

    const metadata: WhatsAppChannelMetadata = {
        kind: 'whatsapp_channel',
        agent_id: opts.agentId,
        phone_number_id: phoneNumberId,
        display_phone_number: details.displayPhoneNumber,
        verified_name: details.verifiedName,
        app_secret_encrypted: secretEncrypted,
        verify_token: opts.existing?.metadata.verify_token ?? `cencori_${randomBytes(16).toString('hex')}`,
        enabled: opts.enabled ?? opts.existing?.metadata.enabled ?? true,
        // A different number has to be verified with Meta again.
        webhook_verified_at: opts.existing?.metadata.phone_number_id === phoneNumberId ? opts.existing.metadata.webhook_verified_at : null,
        last_message_at: opts.existing?.metadata.last_message_at ?? null,
        daily_session_cap: Math.min(100_000, Math.max(1, Math.floor(opts.dailySessionCap ?? opts.existing?.metadata.daily_session_cap ?? 500))),
    };
    const row = {
        project_id: opts.projectId,
        connector_slug: WHATSAPP_CHANNEL_SLUG,
        owner_type: 'platform',
        status: 'active',
        encrypted_access_ref: encryptApiKey(token, opts.organizationId),
        key_hint: details.displayPhoneNumber ?? phoneNumberId,
        metadata,
        last_error: null,
    };
    const write = opts.existing
        ? db.from('tool_connections').update(row).eq('id', opts.existing.id).select(COLUMNS).single()
        : db.from('tool_connections').insert(row).select(COLUMNS).single();
    const { data, error } = await write;
    const channel = toChannel(data as Record<string, unknown> | null);
    if (error || !channel) return { ok: false, status: 502, message: 'Couldn\'t save the WhatsApp channel. Try again.' };
    return { ok: true, channel };
}

/**
 * Save a number connected through Embedded Signup: the business token from
 * the signup, the number and its WhatsApp Business Account. Replaces whatever
 * the agent had (including a number on the business's own Meta app).
 */
export async function saveSignupChannel(
    db: Admin,
    opts: { projectId: string; organizationId: string; agentId: string; existing: WhatsAppChannel | null; phoneNumberId: string; wabaId: string; accessToken: string; coexistence: boolean },
): Promise<{ ok: true; channel: WhatsAppChannel } | { ok: false; status: number; message: string }> {
    const details = await lookupPhoneNumber(opts.phoneNumberId, opts.accessToken).catch(() => ({ displayPhoneNumber: null, verifiedName: null }));
    const metadata: WhatsAppChannelMetadata = {
        kind: 'whatsapp_channel',
        agent_id: opts.agentId,
        phone_number_id: opts.phoneNumberId,
        display_phone_number: details.displayPhoneNumber,
        verified_name: details.verifiedName,
        app_secret_encrypted: null,
        verify_token: opts.existing?.metadata.verify_token ?? `cencori_${randomBytes(16).toString('hex')}`,
        managed: true,
        waba_id: opts.wabaId,
        coexistence: opts.coexistence,
        enabled: opts.existing?.metadata.enabled ?? true,
        webhook_verified_at: new Date().toISOString(),
        last_message_at: opts.existing?.metadata.last_message_at ?? null,
        daily_session_cap: opts.existing?.metadata.daily_session_cap ?? 500,
    };
    const row = {
        project_id: opts.projectId,
        connector_slug: WHATSAPP_CHANNEL_SLUG,
        owner_type: 'platform',
        status: 'active',
        encrypted_access_ref: encryptApiKey(opts.accessToken, opts.organizationId),
        key_hint: details.displayPhoneNumber ?? opts.phoneNumberId,
        metadata,
        last_error: null,
    };
    // One agent per number: a number moved here from another agent leaves it.
    await db.from('tool_connections').delete().eq('connector_slug', WHATSAPP_CHANNEL_SLUG).eq('metadata->>phone_number_id', opts.phoneNumberId).neq('metadata->>agent_id', opts.agentId);
    const write = opts.existing
        ? db.from('tool_connections').update(row).eq('id', opts.existing.id).select(COLUMNS).single()
        : db.from('tool_connections').insert(row).select(COLUMNS).single();
    const { data, error } = await write;
    const channel = toChannel(data as Record<string, unknown> | null);
    if (error || !channel) return { ok: false, status: 502, message: 'Couldn\'t save the WhatsApp channel. Try again.' };
    return { ok: true, channel };
}

/**
 * Save a number connected through Kapso. Nothing secret is stored: Kapso
 * holds the business's token and Cencori acts with its own Kapso key.
 * Replaces whatever the agent had, and takes the number from any other agent.
 */
export async function saveKapsoChannel(
    db: Admin,
    opts: {
        projectId: string;
        agentId: string;
        existing: WhatsAppChannel | null;
        customerId: string;
        number: { phone_number_id: string; display_phone_number: string | null; verified_name: string | null; business_account_id: string | null; is_coexistence: boolean };
    },
): Promise<{ ok: true; channel: WhatsAppChannel } | { ok: false; status: number; message: string }> {
    const { number } = opts;
    const metadata: WhatsAppChannelMetadata = {
        kind: 'whatsapp_channel',
        agent_id: opts.agentId,
        phone_number_id: number.phone_number_id,
        display_phone_number: number.display_phone_number,
        verified_name: number.verified_name,
        app_secret_encrypted: null,
        verify_token: opts.existing?.metadata.verify_token ?? `cencori_${randomBytes(16).toString('hex')}`,
        managed: true,
        provider: 'kapso',
        kapso_customer_id: opts.customerId,
        waba_id: number.business_account_id,
        coexistence: number.is_coexistence,
        enabled: opts.existing?.metadata.enabled ?? true,
        webhook_verified_at: new Date().toISOString(),
        last_message_at: opts.existing?.metadata.last_message_at ?? null,
        daily_session_cap: opts.existing?.metadata.daily_session_cap ?? 500,
    };
    const row = {
        project_id: opts.projectId,
        connector_slug: WHATSAPP_CHANNEL_SLUG,
        owner_type: 'platform',
        status: 'active',
        encrypted_access_ref: null,
        key_hint: number.display_phone_number ?? number.phone_number_id,
        metadata,
        last_error: null,
    };
    await db.from('tool_connections').delete().eq('connector_slug', WHATSAPP_CHANNEL_SLUG).eq('metadata->>phone_number_id', number.phone_number_id).neq('metadata->>agent_id', opts.agentId);
    const write = opts.existing
        ? db.from('tool_connections').update(row).eq('id', opts.existing.id).select(COLUMNS).single()
        : db.from('tool_connections').insert(row).select(COLUMNS).single();
    const { data, error } = await write;
    const channel = toChannel(data as Record<string, unknown> | null);
    if (error || !channel) return { ok: false, status: 502, message: 'Couldn\'t save the WhatsApp channel. Try again.' };
    return { ok: true, channel };
}

/**
 * Give Cencori's system user a seat on a business's WhatsApp account, so one
 * permanent Cencori token can answer for every connected number. Uses Cencori's
 * own token: the account is shared with Cencori's business by the signup.
 */
export async function assignSystemUserToWaba(wabaId: string, systemUserId: string, systemUserToken: string): Promise<void> {
    const params = new URLSearchParams({ user: systemUserId, tasks: JSON.stringify(['MANAGE']) });
    await graph('POST', `/${encodeURIComponent(wabaId)}/assigned_users?${params}`, systemUserToken);
}

/**
 * The token to act for a channel with: Cencori's Kapso key for a Kapso number,
 * Cencori's permanent one when it has a seat, the stored one otherwise.
 */
export function channelAccessToken(channel: WhatsAppChannel, decrypt: (value: string) => string | null): string | null {
    if (channel.metadata.provider === 'kapso') return process.env.KAPSO_API_KEY ?? null;
    const shared = process.env.META_SYSTEM_USER_TOKEN;
    if (channel.metadata.managed && channel.metadata.system_user_assigned && shared) return shared;
    return channel.accessTokenEncrypted ? decrypt(channel.accessTokenEncrypted) : null;
}

/** Subscribe Cencori's app to a WhatsApp Business Account, so its messages reach the shared webhook. */
export async function subscribeAppToWaba(wabaId: string, accessToken: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(wabaId)}/subscribed_apps`, accessToken, {});
}

/** Stop Cencori's app hearing from a WhatsApp Business Account. */
export async function unsubscribeAppFromWaba(wabaId: string, accessToken: string): Promise<void> {
    await graph('DELETE', `/${encodeURIComponent(wabaId)}/subscribed_apps`, accessToken);
}

/**
 * Ask Meta for a coexistence number's contacts, or its chats of the last six
 * months; they come to the webhook. Each can be asked for once, within a day
 * of connecting.
 */
export async function requestAppData(phoneNumberId: string, accessToken: string, what: 'smb_app_state_sync' | 'history'): Promise<void> {
    await graph('POST', `/${encodeURIComponent(phoneNumberId)}/smb_app_data`, accessToken, { messaging_product: 'whatsapp', sync_type: what });
}

/** Sends one text exactly as written; its id at WhatsApp. */
export async function sendExactText(phoneNumberId: string, accessToken: string, to: string, body: string): Promise<string | null> {
    const sent = await graph<{ messages?: Array<{ id?: string }> }>('POST', `/${encodeURIComponent(phoneNumberId)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { body, preview_url: true },
    });
    return sent?.messages?.[0]?.id ?? null;
}

/**
 * Turn a newly added number on for the Cloud API. Numbers that stay on the
 * WhatsApp Business app (coexistence) are already registered and skip this.
 */
export async function registerPhoneNumber(phoneNumberId: string, accessToken: string, pin: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(phoneNumberId)}/register`, accessToken, { messaging_product: 'whatsapp', pin });
}

/**
 * Numbers on Cencori's own WhatsApp account ("give your employee a number"):
 * add one, have Meta text or call it a code, check the code. Then
 * registerPhoneNumber turns it on. No Facebook login for the owner: the
 * account is ours, acted on with our system user's token.
 */
export async function addPhoneNumber(wabaId: string, accessToken: string, number: { cc: string; phoneNumber: string; verifiedName: string }): Promise<string> {
    const params = new URLSearchParams({ cc: number.cc, phone_number: number.phoneNumber, verified_name: number.verifiedName });
    const added = await graph<{ id?: string }>('POST', `/${encodeURIComponent(wabaId)}/phone_numbers?${params}`, accessToken);
    if (!added.id) throw new Error('Meta didn\'t add the number.');
    return added.id;
}

/** A number already on the account (added before, by a retry or another try), by its digits. */
export async function findPhoneNumber(wabaId: string, accessToken: string, digits: string): Promise<{ id: string; status: string | null; verifiedName: string | null } | null> {
    const listed = await graph<{ data?: Array<{ id: string; display_phone_number?: string; status?: string; verified_name?: string }> }>('GET', `/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,status,verified_name&limit=200`, accessToken);
    const found = listed.data?.find((number) => (number.display_phone_number ?? '').replace(/\D/g, '') === digits);
    return found ? { id: found.id, status: found.status ?? null, verifiedName: found.verified_name ?? null } : null;
}

/**
 * Let go of a number on Cencori's own account: off the Cloud API (so it can go back on the
 * WhatsApp app, or to another employee), then off the account itself where Meta allows it.
 */
export async function releasePhoneNumber(phoneNumberId: string, accessToken: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(phoneNumberId)}/deregister`, accessToken, {});
    await graph('DELETE', `/${encodeURIComponent(phoneNumberId)}`, accessToken).catch((error) => {
        // Deregistered is what matters; a number Meta won't delete outright just stays listed, unused.
        console.warn('[whatsapp] number deregistered but not deleted', phoneNumberId, error instanceof Error ? error.message : error);
    });
}

export async function requestVerificationCode(phoneNumberId: string, accessToken: string, method: 'SMS' | 'VOICE'): Promise<void> {
    await graph('POST', `/${encodeURIComponent(phoneNumberId)}/request_code?${new URLSearchParams({ code_method: method, language: 'en' })}`, accessToken);
}

export async function verifyPhoneCode(phoneNumberId: string, accessToken: string, code: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(phoneNumberId)}/verify_code?${new URLSearchParams({ code })}`, accessToken);
}

/**
 * Which WhatsApp account and number a signup token was granted for, from the
 * token itself. The popup reports them by message; the redirect version of the
 * signup doesn't, so the server asks Meta. The number is the one onboarded
 * most recently (a business may have others on the same account).
 */
export async function signupTargets(accessToken: string, appId: string, appSecret: string): Promise<{ wabaId: string; phoneNumberId: string }> {
    const params = new URLSearchParams({ input_token: accessToken, access_token: `${appId}|${appSecret}` });
    // The app's own token goes in the address; no Authorization header (Meta refuses both at once).
    const response = await safeOutboundFetch(`${GRAPH}/debug_token?${params}`, { signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS) });
    const debug = await response.json().catch(() => null) as { data?: { granular_scopes?: Array<{ scope: string; target_ids?: string[] }> }; error?: { message?: string } } | null;
    if (!response.ok || !debug) throw new Error(debug?.error?.message ?? `Meta didn't describe the sign-up (${response.status})`);
    const scopes = debug.data?.granular_scopes ?? [];
    const wabaId = (scopes.find((s) => s.scope === 'whatsapp_business_management')?.target_ids ?? scopes.find((s) => s.scope === 'whatsapp_business_messaging')?.target_ids ?? []).at(-1);
    if (!wabaId) throw new Error('Meta didn\'t say which WhatsApp account was connected.');
    const numbers = await graph<{ data?: Array<{ id: string; last_onboarded_time?: string }> }>('GET', `/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,last_onboarded_time`, accessToken);
    const list = [...(numbers.data ?? [])].sort((a, b) => Date.parse(b.last_onboarded_time ?? '0') - Date.parse(a.last_onboarded_time ?? '0'));
    if (!list[0]) throw new Error('No number was added in the sign-up.');
    return { wabaId, phoneNumberId: list[0].id };
}

/** Swap the code from Embedded Signup for a business token (needs Cencori's app secret, so server-side only). */
export async function exchangeSignupCode(code: string, appId: string, appSecret: string, redirectUri?: string): Promise<string> {
    // The redirect version of the signup (no popup) must name the same address it came back to.
    const params = new URLSearchParams({ client_id: appId, client_secret: appSecret, code, ...(redirectUri ? { redirect_uri: redirectUri } : {}) });
    const response = await safeOutboundFetch(`${GRAPH}/oauth/access_token?${params}`, { signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS) });
    const json = await response.json().catch(() => null) as { access_token?: string; error?: { message?: string } } | null;
    if (!response.ok || !json?.access_token) throw new Error(json?.error?.message ?? `Meta didn't accept the sign-up (${response.status})`);
    return json.access_token;
}

export async function patchChannelMetadata(db: Admin, channel: WhatsAppChannel, patch: Partial<WhatsAppChannelMetadata>): Promise<void> {
    await db.from('tool_connections').update({ metadata: { ...channel.metadata, ...patch } }).eq('id', channel.id);
}

/** Meta's webhook signature: HMAC-SHA256 of the raw body with the app secret. */
export function verifyWhatsAppSignature(rawBody: string, header: string | null, appSecret: string): boolean {
    if (!header?.startsWith('sha256=')) return false;
    const expected = Buffer.from(createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex'));
    const given = Buffer.from(header.slice(7));
    return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface InboundMessage {
    id: string;
    /** The customer's WhatsApp number (wa_id). */
    from: string;
    name: string | null;
    /** The text, or null for a message type the agent can't read yet. */
    text: string | null;
    /** A voice note or audio file, transcribed before the agent answers. */
    audio: { id: string; mimeType: string | null } | null;
    /** A picture or a document (with its caption): what a business's owner sends lands in Tensor's project. */
    media?: { id: string; mimeType: string | null; kind: 'image' | 'document'; caption: string | null; filename: string | null } | null;
    type: string;
    phoneNumberId: string;
    /** The message they replied to, by WhatsApp's id for it. */
    replyTo?: string | null;
}

/** Customer messages in a webhook delivery (status updates and other events are skipped). */
export function parseInbound(payload: unknown): InboundMessage[] {
    const out: InboundMessage[] = [];
    const entries = (payload as { entry?: Array<{ changes?: Array<{ field?: string; value?: Record<string, unknown> }> }> } | null)?.entry ?? [];
    for (const entry of entries) {
        for (const change of entry.changes ?? []) {
            if (change.field !== 'messages' || !change.value) continue;
            const value = change.value as {
                metadata?: { phone_number_id?: string };
                contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
                messages?: Array<{
                    id?: string;
                    from?: string;
                    type?: string;
                    context?: { id?: string };
                    text?: { body?: string };
                    button?: { text?: string };
                    interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
                    audio?: { id?: string; mime_type?: string };
                    image?: { id?: string; mime_type?: string; caption?: string };
                    document?: { id?: string; mime_type?: string; caption?: string; filename?: string };
                }>;
            };
            for (const message of value.messages ?? []) {
                if (!message.id || !message.from) continue;
                const text = message.type === 'text' ? message.text?.body ?? null
                    : message.type === 'button' ? message.button?.text ?? null
                    : message.type === 'interactive' ? message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? null
                    : null;
                out.push({
                    id: message.id,
                    from: message.from,
                    name: value.contacts?.find((c) => c.wa_id === message.from)?.profile?.name ?? null,
                    text: text?.trim() ? text.trim().slice(0, 4000) : null,
                    audio: message.type === 'audio' && message.audio?.id ? { id: message.audio.id, mimeType: message.audio.mime_type ?? null } : null,
                    media: message.type === 'image' && message.image?.id
                        ? { id: message.image.id, mimeType: message.image.mime_type ?? null, kind: 'image' as const, caption: message.image.caption?.trim().slice(0, 1000) || null, filename: null }
                        : message.type === 'document' && message.document?.id
                            ? { id: message.document.id, mimeType: message.document.mime_type ?? null, kind: 'document' as const, caption: message.document.caption?.trim().slice(0, 1000) || null, filename: message.document.filename?.slice(0, 120) ?? null }
                            : null,
                    type: message.type ?? 'unknown',
                    phoneNumberId: value.metadata?.phone_number_id ?? '',
                    replyTo: message.context?.id ?? null,
                });
            }
        }
    }
    return out;
}

/**
 * A message the business sent from the WhatsApp Business app on its phone
 * (coexistence): Meta reports it as an "echo" (the smb_message_echoes field).
 */
export interface OwnerEcho {
    id: string;
    /** The customer it went to (wa_id). */
    to: string;
    text: string;
    phoneNumberId: string;
}

const ECHO_LABELS: Record<string, string> = { image: '[Sent a photo]', video: '[Sent a video]', audio: '[Sent a voice note]', document: '[Sent a document]', sticker: '[Sent a sticker]', location: '[Sent a location]' };

/** The owner's own messages in a webhook delivery (coexistence echoes). */
export function parseOwnerEchoes(payload: unknown): OwnerEcho[] {
    const out: OwnerEcho[] = [];
    const entries = (payload as { entry?: Array<{ changes?: Array<{ field?: string; value?: Record<string, unknown> }> }> } | null)?.entry ?? [];
    for (const entry of entries) {
        for (const change of entry.changes ?? []) {
            if (change.field !== 'smb_message_echoes' || !change.value) continue;
            const value = change.value as {
                metadata?: { phone_number_id?: string };
                message_echoes?: Array<{ id?: string; to?: string; type?: string; text?: { body?: string }; image?: { caption?: string } }>;
            };
            for (const echo of value.message_echoes ?? []) {
                if (!echo.id || !echo.to) continue;
                const text = echo.type === 'text' ? echo.text?.body?.trim() : echo.image?.caption?.trim() || ECHO_LABELS[echo.type ?? ''] || '[Sent a message]';
                if (!text) continue;
                out.push({ id: echo.id, to: echo.to, text: text.slice(0, 4000), phoneNumberId: value.metadata?.phone_number_id ?? '' });
            }
        }
    }
    return out;
}

/** Markdown from the model in WhatsApp's own formatting, which has no headings or links syntax. */
export function toWhatsAppText(markdown: string): string {
    return markdown
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/__(.+?)__/g, '_$1_')
        .replace(/~~(.+?)~~/g, '~$1~')
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
        .replace(/^\s*[-*]\s+/gm, '• ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Split at paragraph, then line, then word boundaries to fit WhatsApp's limit. */
export function splitForWhatsApp(text: string, max = WHATSAPP_TEXT_MAX): string[] {
    const parts: string[] = [];
    let rest = text;
    while (rest.length > max) {
        const window = rest.slice(0, max);
        const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '));
        const at = cut > max / 2 ? cut : max;
        parts.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
    return parts;
}

/** Voice notes this size or larger aren't fetched (about 15 minutes of WhatsApp voice). */
export const MAX_VOICE_NOTE_BYTES = 8 * 1024 * 1024;

/**
 * A media file a customer sent: Meta gives a short-lived URL for the media id,
 * which is fetched with the same token.
 */
export async function downloadMedia(channel: WhatsAppChannel, accessToken: string, mediaId: string, fallbackType = 'audio/ogg', maxBytes = MAX_VOICE_NOTE_BYTES): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
    const via = viaOf(channel);
    // Kapso needs the number that owns the file, and hands back its own signed download link.
    const query = via === 'kapso' ? `?phone_number_id=${encodeURIComponent(channel.metadata.phone_number_id)}` : '';
    const info = await graph<{ url?: string; download_url?: string; mime_type?: string; file_size?: number | string }>('GET', `/${encodeURIComponent(mediaId)}${query}`, accessToken, undefined, via);
    const address = via === 'kapso' ? info.download_url : info.url;
    if (!address) throw new Error('WhatsApp gave no address for that file');
    if (Number(info.file_size ?? 0) > maxBytes) throw Object.assign(new Error('That file is too large'), { code: 'too_large' });
    const response = await safeOutboundFetch(address, {
        ...(via === 'kapso' ? {} : { headers: { Authorization: `Bearer ${accessToken}` } }),
        signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Couldn't download the file (${response.status})`);
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxBytes) throw Object.assign(new Error('That file is too large'), { code: 'too_large' });
    return { bytes, mimeType: (info.mime_type ?? fallbackType).split(';')[0].trim() };
}

/** Mark the customer's message read and show "typing…" while the agent works (best-effort). */
export async function markReadAndTyping(channel: WhatsAppChannel, accessToken: string, messageId: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
        typing_indicator: { type: 'text' },
    }, viaOf(channel)).catch(() => undefined);
}

/** A picture, by its public address, with an optional caption. */
export async function sendImage(channel: WhatsAppChannel, accessToken: string, to: string, link: string, caption?: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'image',
        image: { link, ...(caption ? { caption: caption.slice(0, 1000) } : {}) },
    }, viaOf(channel));
}

/** Gives WhatsApp a file to send; the id it is sent by. Kept there for 30 days. */
export async function uploadMedia(channel: WhatsAppChannel, accessToken: string, file: { name: string; mimeType: string; bytes: Uint8Array }): Promise<string> {
    const via = viaOf(channel);
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', file.mimeType);
    form.set('file', new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }), file.name);
    const response = await safeOutboundFetch(`${via === 'kapso' ? KAPSO_META_BASE : GRAPH}/${encodeURIComponent(channel.metadata.phone_number_id)}/media`, {
        method: 'POST',
        headers: { ...(via === 'kapso' ? { 'X-API-Key': accessToken } : { Authorization: `Bearer ${accessToken}` }), Accept: 'application/json' },
        body: form,
        signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
    });
    const json = await response.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
    if (!response.ok || !json?.id) throw new Error(json?.error?.message ?? `WhatsApp did not take the file (${response.status})`);
    return json.id;
}

/** Sends a file WhatsApp was given: a document under its name, or a picture. Its id there. */
export async function sendMedia(channel: WhatsAppChannel, accessToken: string, to: string, file: { id: string; as: 'document' | 'image'; name: string }): Promise<string | null> {
    const sent = await graph<{ messages?: Array<{ id?: string }> }>('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: file.as,
        [file.as]: file.as === 'document' ? { id: file.id, filename: file.name } : { id: file.id },
    }, viaOf(channel));
    return sent?.messages?.[0]?.id ?? null;
}

/** Sends a reply, split into WhatsApp-sized messages; returns how many messages went out. `onSent`: each one's id at WhatsApp, and its words. */
export async function sendText(channel: WhatsAppChannel, accessToken: string, to: string, text: string, replyTo?: string, onSent?: (id: string, body: string) => unknown): Promise<number> {
    const parts = splitForWhatsApp(toWhatsAppText(text));
    for (const [index, body] of parts.entries()) {
        const sent = await graph<{ messages?: Array<{ id?: string }> }>('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to,
            type: 'text',
            text: { body, preview_url: true },
            // The first part quotes the customer's message, so a reply after a pause is clearly an answer.
            ...(index === 0 && replyTo ? { context: { message_id: replyTo } } : {}),
        }, viaOf(channel));
        const id = sent?.messages?.[0]?.id;
        if (id) await onSent?.(id, body);
    }
    return parts.length;
}

/** An emoji reaction on one of their messages, as a person reacts in WhatsApp. */
export async function sendReaction(channel: WhatsAppChannel, accessToken: string, to: string, messageId: string, emoji: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'reaction',
        reaction: { message_id: messageId, emoji },
    }, viaOf(channel));
}

/**
 * A message template, for writing first or after WhatsApp's 24-hour window
 * (an appointment reminder): Meta has to approve it on the number's WhatsApp
 * account before it can be sent, and charges for each one sent.
 */
export interface TemplateSpec {
    name: string;
    language: string;
    category: 'UTILITY' | 'MARKETING';
    /** The body with {{1}}, {{2}}… for the values filled in per message. */
    body: string;
    /** Sample values for Meta's review, one per placeholder. */
    example: string[];
}

export type TemplateStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'PAUSED' | 'DISABLED' | 'MISSING';

/** Where a template stands on the number's WhatsApp account. */
export async function templateStatus(channel: WhatsAppChannel, accessToken: string, name: string): Promise<TemplateStatus> {
    const wabaId = channel.metadata.waba_id;
    if (!wabaId) return 'MISSING';
    const found = await graph<{ data?: Array<{ name?: string; status?: string }> }>('GET', `/${encodeURIComponent(wabaId)}/message_templates?name=${encodeURIComponent(name)}&fields=name,status`, accessToken, undefined, viaOf(channel));
    const status = found.data?.find((template) => template.name === name)?.status?.toUpperCase();
    return (status && ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED'].includes(status) ? status : status ? 'PENDING' : 'MISSING') as TemplateStatus;
}

/** Submit a template for Meta's approval, unless the account already has it. Returns where it stands. */
export async function ensureTemplate(channel: WhatsAppChannel, accessToken: string, spec: TemplateSpec): Promise<TemplateStatus> {
    const current = await templateStatus(channel, accessToken, spec.name);
    if (current !== 'MISSING' || !channel.metadata.waba_id) return current;
    const created = await graph<{ status?: string }>('POST', `/${encodeURIComponent(channel.metadata.waba_id)}/message_templates`, accessToken, {
        name: spec.name,
        language: spec.language,
        category: spec.category,
        components: [{ type: 'BODY', text: spec.body, example: { body_text: [spec.example] } }],
    }, viaOf(channel));
    const status = created.status?.toUpperCase();
    return (status === 'APPROVED' || status === 'REJECTED' ? status : 'PENDING') as TemplateStatus;
}

/**
 * An authentication template (Meta's own "<code> is your verification code"
 * with a Copy code button) on the number's WhatsApp account: submitted when
 * missing; returns where it stands.
 */
export async function ensureCodeTemplate(channel: WhatsAppChannel, accessToken: string, name: string): Promise<TemplateStatus> {
    const current = await templateStatus(channel, accessToken, name);
    if (current !== 'MISSING' || !channel.metadata.waba_id) return current;
    const created = await graph<{ status?: string }>('POST', `/${encodeURIComponent(channel.metadata.waba_id)}/message_templates`, accessToken, {
        name,
        language: 'en',
        category: 'AUTHENTICATION',
        components: [
            { type: 'BODY', add_security_recommendation: true },
            { type: 'FOOTER', code_expiration_minutes: 15 },
            { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] },
        ],
    }, viaOf(channel));
    const status = created.status?.toUpperCase();
    return (status === 'APPROVED' || status === 'REJECTED' ? status : 'PENDING') as TemplateStatus;
}

/** Send a code with an authentication template (the code goes in the body and the copy button). */
export async function sendCodeTemplate(channel: WhatsAppChannel, accessToken: string, to: string, name: string, code: string): Promise<void> {
    await graph('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        template: {
            name,
            language: { code: 'en' },
            components: [
                { type: 'body', parameters: [{ type: 'text', text: code }] },
                { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
            ],
        },
    }, viaOf(channel));
}

/** Send an approved template with its values filled in. */
export async function sendTemplate(channel: WhatsAppChannel, accessToken: string, to: string, spec: Pick<TemplateSpec, 'name' | 'language'>, values: string[]): Promise<void> {
    await graph('POST', `/${encodeURIComponent(channel.metadata.phone_number_id)}/messages`, accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        // Meta rejects empty or multi-line values in a template.
        template: { name: spec.name, language: { code: spec.language }, components: [{ type: 'body', parameters: values.map((value) => ({ type: 'text', text: value.replace(/\s+/g, ' ').trim() || '-' })) }] },
    }, viaOf(channel));
}

export interface WhatsAppCatalogProduct { id: string; name: string; price: string; description: string; inventory: number | null; availability: string }

/**
 * The products in the catalog connected to the business's WhatsApp account
 * (Commerce Manager), up to 500. Needs the catalog_management permission on
 * the token; Meta refuses with code 10 or 200 without it.
 */
export async function readWhatsAppCatalog(channel: WhatsAppChannel, accessToken: string): Promise<WhatsAppCatalogProduct[]> {
    const wabaId = channel.metadata.waba_id;
    if (!wabaId) throw new Error('This number has no WhatsApp business account.');
    // Kapso's copy of the Graph API doesn't carry catalogs (404).
    if (channel.metadata.provider === 'kapso') throw new Error('To sync your WhatsApp catalog, connect WhatsApp again with Meta (Connect WhatsApp), then try again.');
    const via = viaOf(channel);
    try {
        const catalogs = await graph<{ data?: Array<{ id: string }> }>('GET', `/${encodeURIComponent(wabaId)}/product_catalogs`, accessToken, undefined, via);
        const catalogId = catalogs.data?.[0]?.id;
        if (!catalogId) throw new Error('No catalog is connected to this WhatsApp number yet.');
        const products: WhatsAppCatalogProduct[] = [];
        let after: string | null = null;
        do {
            const params = new URLSearchParams({ fields: 'id,retailer_id,name,price,description,inventory,availability', limit: '100', ...(after ? { after } : {}) });
            const page: { data?: Array<Record<string, unknown>>; paging?: { cursors?: { after?: string }; next?: string } } = await graph('GET', `/${encodeURIComponent(catalogId)}/products?${params}`, accessToken, undefined, via);
            for (const item of page.data ?? []) {
                products.push({
                    id: String(item.retailer_id ?? item.id),
                    name: String(item.name ?? ''),
                    price: String(item.price ?? ''),
                    description: String(item.description ?? ''),
                    inventory: typeof item.inventory === 'number' ? item.inventory : null,
                    availability: String(item.availability ?? 'in stock'),
                });
            }
            after = page.paging?.next ? page.paging.cursors?.after ?? null : null;
        } while (after && products.length < 500);
        return products.slice(0, 500);
    } catch (error) {
        const code = (error as { code?: number }).code;
        if (code === 10 || code === 200 || code === 100) throw new Error('Meta hasn\'t let Cencori read WhatsApp catalogs yet. Use screenshots of your catalog for now.');
        throw error;
    }
}

/**
 * A number's WhatsApp profile: what people see when they open its chat (about, description,
 * websites, picture). The picture goes up through Meta's upload API first (META_APP_ID), and a
 * picture refused there leaves the rest set; `picture` in the answer says which happened.
 */
export async function setBusinessProfile(
    phoneNumberId: string,
    accessToken: string,
    profile: { about?: string; description?: string; websites?: string[]; email?: string; vertical?: string; picture?: { bytes: Uint8Array; type: 'image/png' | 'image/jpeg' } },
): Promise<{ picture: 'set' | 'none' | 'failed' }> {
    let handle: string | null = null;
    let picture: 'set' | 'none' | 'failed' = 'none';
    if (profile.picture) {
        handle = await uploadForProfile(accessToken, profile.picture).catch((error) => {
            console.error('[WhatsApp] Uploading the profile picture failed', error instanceof Error ? error.message : error);
            return null;
        });
        picture = handle ? 'set' : 'failed';
    }
    await graph('POST', `/${encodeURIComponent(phoneNumberId)}/whatsapp_business_profile`, accessToken, {
        messaging_product: 'whatsapp',
        ...(profile.about ? { about: profile.about.slice(0, 139) } : {}),
        ...(profile.description ? { description: profile.description.slice(0, 512) } : {}),
        ...(profile.websites?.length ? { websites: profile.websites.slice(0, 2) } : {}),
        ...(profile.email ? { email: profile.email } : {}),
        ...(profile.vertical ? { vertical: profile.vertical } : {}),
        ...(handle ? { profile_picture_handle: handle } : {}),
    });
    return { picture };
}

/** Meta's resumable upload, in one piece: a session on the app, then the bytes; its handle names the file. */
async function uploadForProfile(accessToken: string, file: { bytes: Uint8Array; type: string }): Promise<string> {
    const appId = process.env.META_APP_ID;
    if (!appId) throw new Error('META_APP_ID is not set');
    const session = await graph<{ id?: string }>('POST', `/${encodeURIComponent(appId)}/uploads?file_length=${file.bytes.byteLength}&file_type=${encodeURIComponent(file.type)}`, accessToken);
    if (!session.id) throw new Error('Meta gave no upload session');
    const response = await safeOutboundFetch(`${GRAPH}/${session.id}`, {
        method: 'POST',
        headers: { Authorization: `OAuth ${accessToken}`, file_offset: '0', 'Content-Type': file.type },
        body: file.bytes as BodyInit,
        signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
    });
    const json = await response.json().catch(() => null) as { h?: string; error?: { message?: string } } | null;
    if (!response.ok || !json?.h) throw new Error(json?.error?.message ?? `Upload failed (${response.status})`);
    return json.h;
}
