/**
 * GET /api/projects/:projectId/embedded-agents/:agentId/conversations?limit=20&offset=0
 *
 * One agent's conversations (its turns grouped by session), latest first.
 */

import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { requireProjectAccess } from '@/lib/require-project-access';
import { countFailedTurns, listAgentConversations, loadConversationTurns } from '@/lib/embedded/agent-conversations';

export async function GET(request: Request, ctx: { params: Promise<{ projectId: string; agentId: string }> }) {
    const { projectId, agentId } = await ctx.params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;

    const params = new URL(request.url).searchParams;
    const limit = Math.min(50, Math.max(1, Number(params.get('limit')) || 20));
    // Each read stops at 1,000 rows, so paging does too.
    const offset = Math.min(1_000 - limit - 1, Math.max(0, Number(params.get('offset')) || 0));

    try {
        const db = createAdminClient();
        // One more than the page, to know whether there is a next one.
        const found = await listAgentConversations(db, projectId, agentId, { limit: limit + 1, offset });
        const page = found.slice(0, limit);
        const ids = page.map((conversation) => conversation.id);
        const [first, failed] = await Promise.all([
            loadConversationTurns(db, projectId, ids, { firstTurnOnly: true, textLimit: 200 }),
            countFailedTurns(db, ids),
        ]);
        return NextResponse.json({
            conversations: page.map((conversation) => ({
                ...conversation,
                first_message: first.get(conversation.id)?.find((turn) => turn.prompt)?.prompt ?? null,
                failed: failed.get(conversation.id) ?? 0,
            })),
            has_more: found.length > limit,
        });
    } catch (error) {
        console.error('[Agent conversations] Read failed:', error instanceof Error ? error.message : error);
        return NextResponse.json({ error: 'We could not load this agent\'s conversations.' }, { status: 500 });
    }
}
