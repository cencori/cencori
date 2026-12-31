/**
 * GET …/conversations/export?format=jsonl|csv&session_id=
 *
 * One conversation, or all of the agent's (the latest 1,000), as a file:
 * JSONL to train or evaluate a model, CSV to read in a spreadsheet. Goes back
 * as far as the plan keeps logs, like every other export.
 */

import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { requireProjectAccess } from '@/lib/require-project-access';
import { logRetentionCutoff } from '@/lib/entitlements';
import { CSV_HEADER, conversationCsv, conversationJsonl, isUuid, listAgentConversations, loadConversationTurns, type AgentConversation } from '@/lib/embedded/agent-conversations';

const MAX_CONVERSATIONS = 1_000;
const BATCH = 20;
const MAX_MESSAGE = 100_000;

export async function GET(request: Request, ctx: { params: Promise<{ projectId: string; agentId: string }> }) {
    const { projectId, agentId } = await ctx.params;
    const access = await requireProjectAccess(projectId);
    if (!access.ok) return access.response;

    const params = new URL(request.url).searchParams;
    const format = params.get('format') === 'csv' ? 'csv' : 'jsonl';
    const sessionId = params.get('session_id');
    if (sessionId && !isUuid(sessionId)) return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });

    const db = createAdminClient();
    let conversations: AgentConversation[];
    const customers = new Map<string, string>();
    try {
        conversations = await listAgentConversations(db, projectId, agentId, {
            limit: sessionId ? 1 : MAX_CONVERSATIONS, since: logRetentionCutoff(access.subscriptionTier), sessionId,
        });
        const tenantIds = [...new Set(conversations.map((item) => item.tenant_id).filter((id): id is string => !!id))];
        for (let i = 0; format === 'csv' && i < tenantIds.length; i += 50) {
            const { data, error } = await db.from('platform_tenants').select('id, name').eq('project_id', projectId).in('id', tenantIds.slice(i, i + 50));
            if (error) throw new Error(error.message);
            for (const tenant of data ?? []) customers.set(tenant.id as string, (tenant.name as string | null) ?? '');
        }
    } catch (error) {
        console.error('[Agent conversations] Export failed:', error instanceof Error ? error.message : error);
        return NextResponse.json({ error: 'We could not export these conversations.' }, { status: 500 });
    }
    if (conversations.length === 0) {
        return NextResponse.json({ error: 'Nothing to export: there are no conversations within the history your plan keeps.' }, { status: 404 });
    }

    // Written a few conversations at a time, so a big export never sits in memory.
    const encoder = new TextEncoder();
    let next = 0;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            // The mark makes Excel read the file as UTF-8 (₦, accents).
            if (format === 'csv') controller.enqueue(encoder.encode(`\uFEFF${CSV_HEADER}`));
        },
        async pull(controller) {
            try {
                // Keep going past conversations with nothing to write, or the stream would stall.
                while (next < conversations.length) {
                    const batch = conversations.slice(next, next + BATCH);
                    next += BATCH;
                    const turns = await loadConversationTurns(db, projectId, batch.map((item) => item.id), { textLimit: MAX_MESSAGE });
                    const text = batch.map((item) => {
                        const said = turns.get(item.id) ?? [];
                        return format === 'csv' ? conversationCsv(item, customers.get(item.tenant_id ?? '') ?? '', said) : conversationJsonl(said);
                    }).join('');
                    if (text) { controller.enqueue(encoder.encode(text)); return; }
                }
                controller.close();
            } catch (error) {
                // Fails the download, rather than handing over a file that looks whole.
                console.error('[Agent conversations] Export failed:', error instanceof Error ? error.message : error);
                controller.error(error);
            }
        },
    });

    const name = sessionId ? `conversation-${sessionId.slice(0, 8)}` : `conversations-${new Date().toISOString().slice(0, 10)}`;
    return new Response(body, {
        headers: {
            'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
            'Content-Disposition': `attachment; filename="${name}.${format}"`,
            'Cache-Control': 'no-store',
        },
    });
}
