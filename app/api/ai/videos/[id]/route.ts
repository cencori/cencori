import { NextRequest, NextResponse } from 'next/server';
import { addGatewayHeaders, handleCorsPreFlight, validateGatewayRequest } from '@/lib/gateway-middleware';
import { findVideo, publicVideo, refreshVideo } from '@/lib/video/jobs';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

/** How a video is going. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const validation = await validateGatewayRequest(req);
    if (!validation.success) return validation.response;
    const ctx = validation.context;
    const reply = (body: unknown, status = 200) => addGatewayHeaders(NextResponse.json(body, { status }), { requestId: ctx.requestId });
    const row = await findVideo(ctx.supabase, ctx.projectId, (await params).id);
    if (!row) return reply({ error: 'video_not_found', message: 'No video with this id in this project.' }, 404);
    try {
        return reply(publicVideo(await refreshVideo(ctx.supabase, row)));
    } catch (error) {
        // The provider could not be asked just now. The video is still being made.
        console.error('[Videos] Could not refresh:', error);
        return reply(publicVideo(row));
    }
}
