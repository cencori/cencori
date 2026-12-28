import { NextRequest, NextResponse } from 'next/server';
import { addGatewayHeaders, handleCorsPreFlight, validateGatewayRequest } from '@/lib/gateway-middleware';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { findVideo, refreshVideo, upstreamModel, videoKey } from '@/lib/video/jobs';
import { VIDEO_MODELS } from '@/lib/video/models';
import { VIDEO_CLIENTS } from '@/lib/video/providers';
import { VideoExpiredError } from '@/lib/video/shared';

export const maxDuration = 300;

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** The finished video, as an MP4. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    const ctx = validation.context;
    const reply = (body: unknown, status: number) => addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });
    const found = await findVideo(ctx.supabase, ctx.projectId, (await params).id);
    if (!found) return reply({ error: 'video_not_found', message: 'No video with this id in this project.' }, 404);
    try {
        const row = await refreshVideo(ctx.supabase, found);
        if (row.status === 'failed') return reply({ error: 'video_failed', message: row.error }, 409);
        if (row.status !== 'completed') return reply({ error: 'video_not_ready', message: 'The video is still being made.' }, 409);
        const key = await videoKey(ctx.supabase, row.provider, ctx.projectId, ctx.organizationId, row.own_key);
        if (!key) return reply({ error: 'provider_not_configured', message: 'The key this video was made with is no longer connected.' }, 409);
        const file = await VIDEO_CLIENTS[row.provider].content(key.apiKey, upstreamModel(row), row.upstream_id!);
        const length = file.headers.get('content-length');
        return addGatewayHeaders(new NextResponse(file.body, {
            headers: { 'Content-Type': file.headers.get('content-type') ?? 'video/mp4', 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename="${row.id}.mp4"`, ...(length ? { 'Content-Length': length } : {}) },
        }), { requestId: ctx.requestId });
    } catch (error) {
        if (error instanceof VideoExpiredError) return reply({ error: 'video_expired', message: 'This video can no longer be downloaded. Finished videos are kept for about a day.' }, 410);
        console.error('[Videos] Could not download:', error);
        const failure = mapProviderErrorToHttpResponse(error, VIDEO_MODELS[found.model]?.owner ?? found.provider, found.model);
        return reply({ error: failure.error, message: failure.message }, failure.status);
    }
}
