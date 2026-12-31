import type { createAdminClient } from '@/lib/supabaseAdmin';
import { incrementUsage, logGatewayRequest, type GatewayContext } from '@/lib/gateway-middleware';
import { withUsageMarkup } from '@/lib/billing/usage-markup';
import { getCreditsBalanceForGate } from '@/lib/credits';
import { decryptApiKey } from '@/lib/encryption';
import { getManagedOpenAICompatibleKey } from '@/lib/gateway/providers-setup';
import { resolveProviderKeyRow } from '@/lib/providers/byok-store';
import { VIDEO_CLIENTS } from '@/lib/video/providers';
import type { VideoTask } from '@/lib/video/shared';
import { videoCostUsd, videoMaxCostUsd, VIDEO_MODELS, type VideoProvider, type VideoResolution, type VideoShape } from '@/lib/video/models';

/**
 * A video from the request that starts it to its one charge.
 *
 * It takes minutes, so nothing is charged when it starts: the most it can cost is held back from
 * the organization's credits, and the charge is taken when it is finished. Whoever sees it finished
 * first settles it (the caller asking for it, the watch kept on it, or the ten-minute job), and only
 * one of them can.
 */
type AdminClient = ReturnType<typeof createAdminClient>;

export interface VideoRow {
    id: string;
    project_id: string;
    organization_id: string;
    provider: VideoProvider;
    upstream_id: string | null;
    own_key: boolean;
    model: string;
    seconds: number;
    resolution: VideoResolution;
    ratio: string;
    audio: boolean;
    from_video: boolean;
    status: 'queued' | 'in_progress' | 'completed' | 'failed';
    hold_usd: number;
    charge_usd: number | null;
    error: string | null;
    /** `free`: not charged to credits (the project's own key, or a sponsored model). */
    request: { context: Partial<GatewayContext>; payload: Record<string, unknown>; free: boolean } | null;
    created_at: string;
    settled_at: string | null;
}

/** Providers bill a clip a few tokens either side of the sum, so a hold leaves room. */
const HOLD_MARGIN = 1.1;
/** After this a video that never finished is given up on, and its hold released. */
const GIVE_UP_MS = 24 * 60 * 60 * 1000;

/** A watch on one video: how often it is checked, and for how long before the ten-minute job has it. */
const WATCH_EVERY_MS = 10_000;
const WATCH_FOR_MS = 20 * 60_000;

export function videoHoldUsd(video: VideoShape): number {
    return withUsageMarkup(videoMaxCostUsd(video)) * HOLD_MARGIN;
}

const shapeOf = (row: VideoRow): VideoShape => ({ model: row.model, resolution: row.resolution, seconds: row.seconds, audio: row.audio, fromVideo: row.from_video });

/** The id `row.provider` knows the row's model by. */
export function upstreamModel(row: Pick<VideoRow, 'model' | 'provider'>): string {
    return VIDEO_MODELS[row.model]?.providers.find(({ id }) => id === row.provider)?.model ?? row.model;
}

/**
 * The key a provider makes a project's videos with: the project's own B.AI key, else Cencori's. An
 * existing video can only be seen with the kind of key that made it, so `own` asks for that one.
 */
export async function videoKey(supabase: AdminClient, provider: VideoProvider, projectId: string, organizationId: string, own?: boolean): Promise<{ apiKey: string; own: boolean } | null> {
    if (own !== false && provider === 'bai') {
        const saved = await resolveProviderKeyRow(supabase as never, { projectId, provider });
        if (saved?.row.encrypted_key) return { apiKey: decryptApiKey(saved.row.encrypted_key, organizationId), own: true };
        if (own) return null;
    }
    const managed = getManagedOpenAICompatibleKey(provider);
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
    const listCost = made ? videoCostUsd(shapeOf(row), task.tokens) : 0;
    const owed = VIDEO_MODELS[row.model]?.billsReportedCost ? task.costUsd ?? listCost : listCost;
    const charge = made && !row.request?.free ? withUsageMarkup(owed) : 0;
    const closed = { status: task.status, charge_usd: charge, error: made ? null : task.error ?? 'The video could not be made.', settled_at: new Date().toISOString(), request: null };
    const { data, error } = await supabase.from('video_generations').update(closed).eq('id', row.id).is('settled_at', null).select('id').maybeSingle();
    if (error) throw new Error(`Could not settle the video: ${error.message}`);
    if (!data) return await findVideo(supabase, row.project_id, row.id) ?? row;

    const ctx = { ...row.request?.context, supabase, projectId: row.project_id, organizationId: row.organization_id } as GatewayContext;
    await logGatewayRequest(ctx, {
        endpoint: 'videos/generate',
        model: row.model,
        provider: VIDEO_MODELS[row.model]?.owner ?? row.provider,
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
    const settled = { ...row, ...closed };
    // Deliveries are retried for a while, so nobody waits for them. A video that never started was
    // refused to the caller's face and has no id they know.
    if (row.upstream_id) void announce(settled);
    return settled;
}

/** Tell the project's webhooks that a video is over. */
async function announce(row: VideoRow): Promise<void> {
    try {
        const { emitEmbeddedEvent } = await import('@/lib/embedded/runs');
        const { id, ...video } = publicVideo(row);
        await emitEmbeddedEvent(row.project_id, row.status === 'completed' ? 'video.completed' : 'video.failed', { video_id: id, ...video });
    } catch (error) {
        console.error('[Videos] Could not send webhooks:', error);
    }
}

/**
 * Keep checking a video until it is over, so its webhook goes out within seconds of it being ready.
 * Runs on in the server after the response. It is not an after() task on purpose: a restart waits
 * for those. If the server restarts, the ten-minute job settles the video instead.
 */
export async function watchVideo(supabase: AdminClient, row: VideoRow): Promise<void> {
    const until = Date.now() + WATCH_FOR_MS;
    while (Date.now() < until) {
        await new Promise<void>((resolve) => { setTimeout(resolve, WATCH_EVERY_MS).unref?.(); });
        try {
            // Read again: the caller may have seen it finished first.
            const now = await findVideo(supabase, row.project_id, row.id);
            if (!now || (await refreshVideo(supabase, now)).settled_at) return;
        } catch (error) {
            console.warn('[Videos] Could not check a video:', error instanceof Error ? error.message : error);
        }
    }
}

/** Ask the provider how an unfinished video is going, and settle it if it is over. */
export async function refreshVideo(supabase: AdminClient, row: VideoRow): Promise<VideoRow> {
    if (row.settled_at) return row;
    const expired = Date.now() - Date.parse(row.created_at) > GIVE_UP_MS;
    const giveUp = () => settleVideo(supabase, row, { status: 'failed', error: 'The video did not finish in time.' });
    const key = row.upstream_id ? await videoKey(supabase, row.provider, row.project_id, row.organization_id, row.own_key) : null;
    if (!key) return expired ? giveUp() : row;
    let task: VideoTask;
    try {
        task = await VIDEO_CLIENTS[row.provider].check(key.apiKey, upstreamModel(row), row.upstream_id!);
    } catch (error) {
        if (expired) return giveUp();
        throw error;
    }
    if (task.status !== 'in_progress') return settleVideo(supabase, row, task);
    return expired ? giveUp() : { ...row, status: 'in_progress' };
}

/** Settle finished videos nobody came back for. Run every ten minutes by the agent-schedules job. */
export async function settleOpenVideos(supabase: AdminClient, deadline = Infinity): Promise<number> {
    const { data, error } = await supabase.from('video_generations').select('*')
        .is('settled_at', null).lt('created_at', new Date(Date.now() - 5 * 60_000).toISOString()).order('created_at').limit(200);
    if (error) throw new Error(`Could not read open videos: ${error.message}`);
    let settled = 0;
    const rows = (data ?? []) as VideoRow[];
    for (let i = 0; i < rows.length && Date.now() < deadline; i += 10) {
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
        audio: row.audio,
        cost_usd: row.charge_usd === null ? null : Number(row.charge_usd),
        content_url: row.status === 'completed' ? `https://api.cencori.com/v1/videos/${row.id}/content` : null,
        error: row.error ? { message: row.error } : null,
    };
}
