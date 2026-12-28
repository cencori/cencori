import type { createAdminClient } from '@/lib/supabaseAdmin';
import { incrementUsage, logGatewayRequest, type GatewayContext } from '@/lib/gateway-middleware';
import { withUsageMarkup } from '@/lib/billing/usage-markup';
import { getCreditsBalanceForGate } from '@/lib/credits';
import { decryptApiKey } from '@/lib/encryption';
import { getManagedOpenAICompatibleKey } from '@/lib/gateway/providers-setup';
import { resolveProviderKeyRow } from '@/lib/providers/byok-store';
import { getVideoTask, type VideoTask } from '@/lib/video/bai';
import { videoCostUsd, videoTokens, VIDEO_PROVIDER, type VideoResolution } from '@/lib/video/models';

/**
 * A video from the request that starts it to its one charge.
 *
 * It takes minutes, so nothing is charged when it starts: the most it can cost is held back from
 * the organization's credits, and the charge is taken when it is finished. Whoever sees it finished
 * first settles it (the caller asking for it, or the hourly job), and only one of them can.
 */
type AdminClient = ReturnType<typeof createAdminClient>;

export interface VideoRow {
    id: string;
    project_id: string;
    organization_id: string;
    provider: string;
    upstream_id: string | null;
    own_key: boolean;
    model: string;
    seconds: number;
    resolution: VideoResolution;
    ratio: string;
    status: 'queued' | 'in_progress' | 'completed' | 'failed';
    hold_usd: number;
    charge_usd: number | null;
    error: string | null;
    /** `free`: not charged to credits (the project's own key, or a sponsored model). */
    request: { context: Partial<GatewayContext>; payload: Record<string, unknown>; free: boolean } | null;
    created_at: string;
    settled_at: string | null;
}

/** B.AI bills a clip a few tokens either side of the sum, so a hold leaves room. */
const HOLD_MARGIN = 1.1;
/** After this a video that never finished is given up on, and its hold released. */
const GIVE_UP_MS = 24 * 60 * 60 * 1000;

export function videoHoldUsd(model: string, resolution: VideoResolution, seconds: number): number {
    return withUsageMarkup(videoCostUsd(model, resolution, videoTokens(resolution, seconds))) * HOLD_MARGIN;
}

/**
 * The key a project's videos are made with: its own B.AI key, else Cencori's. An existing video can
 * only be seen with the kind of key that made it, so `own` asks for that one.
 */
export async function videoKey(supabase: AdminClient, projectId: string, organizationId: string, own?: boolean): Promise<{ apiKey: string; own: boolean } | null> {
    if (own !== false) {
        const saved = await resolveProviderKeyRow(supabase as never, { projectId, provider: VIDEO_PROVIDER });
        if (saved?.row.encrypted_key) return { apiKey: decryptApiKey(saved.row.encrypted_key, organizationId), own: true };
        if (own) return null;
    }
    const managed = getManagedOpenAICompatibleKey(VIDEO_PROVIDER);
    return managed ? { apiKey: managed, own: false } : null;
}

/** The parts of a request its log row and charge read, without the database client. */
export function keepContext(ctx: GatewayContext): Partial<GatewayContext> {
    const { apiKeyId, environment, keyType, tier, requestId, startTime, clientIp, countryCode, projectName, sponsoredModels, fullySponsoredKey, endUserBillingEnabled, billedEndUserId, agentId, businessPlanCovered, route, tags } = ctx;
    return { apiKeyId, environment, keyType, tier, requestId, startTime, clientIp, countryCode, projectName, sponsoredModels, fullySponsoredKey, endUserBillingEnabled, billedEndUserId, agentId, businessPlanCovered, route, tags };
}

/**
 * Record a video about to be made, with its hold. False when the organization's credits do not
 * cover it on top of the others it has being made: the row goes in before the sum is read, so two
 * requests at once each see the other.
 */
export async function reserveVideo(supabase: AdminClient, row: Omit<VideoRow, 'charge_usd' | 'error' | 'created_at' | 'settled_at' | 'upstream_id' | 'status'>): Promise<boolean> {
    const { error } = await supabase.from('video_generations').insert(row);
    if (error) throw new Error(`Could not record the video: ${error.message}`);
    if (!(row.hold_usd > 0)) return true;
    const { data, error: heldError } = await supabase.from('video_generations')
        .select('hold_usd').eq('organization_id', row.organization_id).is('settled_at', null);
    const held = (data ?? []).reduce((sum, item) => sum + Number(item.hold_usd), 0);
    if (!heldError && await getCreditsBalanceForGate(row.organization_id) >= held) return true;
    await supabase.from('video_generations').delete().eq('id', row.id);
    if (heldError) throw new Error(`Could not read the held credits: ${heldError.message}`);
    return false;
}

export async function findVideo(supabase: AdminClient, projectId: string, id: string): Promise<VideoRow | null> {
    const { data, error } = await supabase.from('video_generations').select('*').eq('id', id).eq('project_id', projectId).maybeSingle();
    if (error) throw new Error(`Could not read the video: ${error.message}`);
    return data as VideoRow | null;
}

/** Close a video and take its charge. Safe to call twice: only the call that closes it charges. */
export async function settleVideo(supabase: AdminClient, row: VideoRow, task: Pick<VideoTask, 'status' | 'tokens' | 'costUsd' | 'error'>): Promise<VideoRow> {
    const made = task.status === 'completed';
    const listCost = made ? videoCostUsd(row.model, row.resolution, task.tokens ?? videoTokens(row.resolution, row.seconds)) : 0;
    const charge = made && !row.request?.free ? withUsageMarkup(listCost) : 0;
    const closed = { status: task.status, charge_usd: charge, error: made ? null : task.error ?? 'The video could not be made.', settled_at: new Date().toISOString(), request: null };
    const { data, error } = await supabase.from('video_generations').update(closed).eq('id', row.id).is('settled_at', null).select('id').maybeSingle();
    if (error) throw new Error(`Could not settle the video: ${error.message}`);
    if (!data) return await findVideo(supabase, row.project_id, row.id) ?? row;

    const ctx = { ...row.request?.context, supabase, projectId: row.project_id, organizationId: row.organization_id } as GatewayContext;
    await logGatewayRequest(ctx, {
        endpoint: 'videos/generate',
        model: row.model,
        provider: row.provider,
        status: made ? 'success' : 'error',
        costUsd: charge,
        providerCostUsd: made ? task.costUsd ?? listCost : 0,
        cencoriChargeUsd: charge,
        errorMessage: made ? undefined : closed.error ?? undefined,
        metadata: { video_id: row.id, seconds: row.seconds, resolution: row.resolution, ratio: row.ratio, ...(task.tokens ? { video_tokens: task.tokens } : {}) },
        requestPayload: row.request?.payload ?? {},
        responsePayload: made ? { content: `[video ${row.id}]` } : undefined,
    });
    if (made) await incrementUsage(ctx, charge);
    return { ...row, ...closed };
}

/** Ask the provider how an unfinished video is going, and settle it if it is over. */
export async function refreshVideo(supabase: AdminClient, row: VideoRow): Promise<VideoRow> {
    if (row.settled_at) return row;
    const expired = Date.now() - Date.parse(row.created_at) > GIVE_UP_MS;
    const giveUp = () => settleVideo(supabase, row, { status: 'failed', error: 'The video did not finish in time.' });
    const key = row.upstream_id ? await videoKey(supabase, row.project_id, row.organization_id, row.own_key) : null;
    if (!key) return expired ? giveUp() : row;
    let task: VideoTask;
    try {
        task = await getVideoTask(key.apiKey, row.upstream_id!);
    } catch (error) {
        if (expired) return giveUp();
        throw error;
    }
    if (task.status !== 'in_progress') return settleVideo(supabase, row, task);
    return expired ? giveUp() : { ...row, status: 'in_progress' };
}

/** Settle finished videos nobody came back for. Run hourly by the gateway-maintenance job. */
export async function settleOpenVideos(supabase: AdminClient): Promise<number> {
    const { data, error } = await supabase.from('video_generations').select('*')
        .is('settled_at', null).lt('created_at', new Date(Date.now() - 10 * 60_000).toISOString()).order('created_at').limit(200);
    if (error) throw new Error(`Could not read open videos: ${error.message}`);
    let settled = 0;
    const rows = (data ?? []) as VideoRow[];
    for (let i = 0; i < rows.length; i += 10) {
        const done = await Promise.allSettled(rows.slice(i, i + 10).map((row) => refreshVideo(supabase, row)));
        settled += done.filter((item) => item.status === 'fulfilled' && item.value.settled_at).length;
        for (const item of done) if (item.status === 'rejected') console.error('[Videos] Could not check a video:', item.reason);
    }
    return settled;
}

/** A video as the API returns it. */
export function publicVideo(row: VideoRow) {
    return {
        id: row.id,
        object: 'video' as const,
        model: row.model,
        status: row.status,
        created_at: Math.floor(Date.parse(row.created_at) / 1000),
        completed_at: row.settled_at ? Math.floor(Date.parse(row.settled_at) / 1000) : null,
        seconds: row.seconds,
        resolution: row.resolution,
        ratio: row.ratio,
        cost_usd: row.charge_usd === null ? null : Number(row.charge_usd),
        content_url: row.status === 'completed' ? `https://api.cencori.com/v1/videos/${row.id}/content` : null,
        error: row.error ? { message: row.error } : null,
    };
}
