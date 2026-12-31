/** GET …/conversations/:sessionId: one conversation, every message in order. */

import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { requireProjectAccess } from '@/lib/require-project-access';
import { isUuid, listAgentConversations, loadConversationTurns } from '@/lib/embedded/agent-conversations';

export async function GET(_request: Request, ctx: { params: Promise<{ projectId: string; agentId: string; sessionId: string }> }) {
    const { projectId, agentId, sessionId } = await ctx.params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;
    if (!isUuid(sessionId)) return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });

    try {
        const db = createAdminClient();
        const [conversation] = await listAgentConversations(db, projectId, agentId, { limit: 1, sessionId });
        if (!conversation) return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });
        const turns = await loadConversationTurns(db, projectId, [conversation.id]);
        return NextResponse.json({ conversation, turns: turns.get(conversation.id) ?? [] });
    } catch (error) {
        console.error('[Agent conversations] Read failed:', error instanceof Error ? error.message : error);
        return NextResponse.json({ error: 'We could not load this conversation.' }, { status: 500 });
    }
}
