/**
 * An agent's conversations: its turns grouped by session, for the console's
 * Runs page and its export.
 *
 * The grouping comes from sessions and session_events. The text comes from the
 * gateway log (ai_requests), joined by the request id each turn records, and
 * never from the events themselves: the log is already masked by the project's
 * data rules, and the events hold what the model needs to carry on.
 */

import type { createAdminClient } from '@/lib/supabaseAdmin';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { withoutCatchUpNote } from '@/lib/studio/takeover';
import { RUN_TEXT_LIMIT, turnText } from '@/lib/embedded/conversation-runs';
import { sessionSource, type SessionSource } from '@/lib/sessions/observability';

type Admin = ReturnType<typeof createAdminClient>;

export interface ConversationTurn {
    turn: number;
    at: string;
    status: 'completed' | 'failed' | 'paused';
    /** Null when no text was kept, or when the turn carries on after an approval. */
    prompt: string | null;
    reply: string | null;
    error: string | null;
    model: string | null;
}

export interface AgentConversation {
    id: string;
    tenant_id: string | null;
    source: SessionSource;
    /** The owner trying the agent from the console, not a customer. */
    preview: boolean;
    turns: number;
    created_at: string;
    updated_at: string;
}

interface SessionRow {
    id: string;
    tenant_id: string | null;
    installation_id: string | null;
    metadata: Record<string, unknown> | null;
    last_turn_number: number | null;
    created_at: string;
    updated_at: string;
}

const COLUMNS = 'id, tenant_id, installation_id, metadata, last_turn_number, created_at, updated_at';
/** Ids per lookup: they travel in the URL. */
const ID_CHUNK = 50;

export function isUuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function chunks<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

function toConversation(row: SessionRow): AgentConversation {
    return {
        id: row.id,
        tenant_id: row.tenant_id,
        source: sessionSource(row),
        preview: row.metadata?.preview === true,
        turns: row.last_turn_number ?? 0,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

/** The agent's conversations, latest activity first. A chat that was opened and never used is not one. */
export async function listAgentConversations(
    db: Admin,
    projectId: string,
    agentId: string,
    options: { limit: number; offset?: number; since?: string | null; sessionId?: string | null },
): Promise<AgentConversation[]> {
    const offset = options.offset ?? 0;
    const pageEnd = offset + options.limit;
    const { since, sessionId } = options;

    const read = async (narrow: { agentId: string } | { installationIds: string[] }): Promise<SessionRow[]> => {
        let query = db.from('sessions').select(COLUMNS).eq('project_id', projectId).gt('last_turn_number', 0);
        query = 'agentId' in narrow
            ? query.eq('agent_id', narrow.agentId)
            : query.is('agent_id', null).in('installation_id', narrow.installationIds);
        if (since) query = query.gte('updated_at', since);
        if (sessionId) query = query.eq('id', sessionId);
        const { data, error } = await query.order('updated_at', { ascending: false }).limit(pageEnd);
        if (error) throw new Error(error.message);
        return (data ?? []) as unknown as SessionRow[];
    };
    // A session started with only an installation carries no agent of its own.
    // sessions.installation_id is text with no foreign key, so it can't be joined.
    const viaInstallations = async () => {
        const { data, error } = await db.from('agent_installations').select('id')
            .eq('project_id', projectId).eq('agent_id', agentId).limit(1_000);
        if (error) throw new Error(error.message);
        const ids = (data ?? []).map((row) => row.id as string);
        return (await Promise.all(chunks(ids, ID_CHUNK).map((installationIds) => read({ installationIds })))).flat();
    };

    const [direct, installed] = await Promise.all([read({ agentId }), viaInstallations()]);
    return [...direct, ...installed]
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
        .slice(offset, pageEnd)
        .map(toConversation);
}

interface EventRow {
    session_id: string;
    turn_number: number;
    event_type: string;
    created_at: string;
    request_id: string | null;
    resumed_from: string | null;
    error: string | null;
}

interface LogRow {
    request_id: string;
    model: string | null;
    request_payload: unknown;
    response_payload: unknown;
}

const ENDED = { 'turn.completed': 'completed', 'turn.failed': 'failed', 'turn.paused': 'paused' } as const;

/** Every finished turn of these sessions, in order, by session id. The caller has checked they belong to the project. */
export async function loadConversationTurns(
    db: Admin,
    projectId: string,
    sessionIds: string[],
    options: { textLimit?: number; firstTurnOnly?: boolean } = {},
): Promise<Map<string, ConversationTurn[]>> {
    const events = (await Promise.all(chunks(sessionIds, ID_CHUNK).map((ids) => fetchAllRows<EventRow>((from, to) => {
        let query = db.from('session_events')
            .select('session_id, turn_number, event_type, created_at, request_id:payload->trace->>request_id, resumed_from:payload->>resumed_from_turn, error:payload->output->>error')
            .in('session_id', ids)
            .in('event_type', ['turn.started', ...Object.keys(ENDED)]);
        if (options.firstTurnOnly) query = query.eq('turn_number', 1);
        return query
            .order('session_id', { ascending: true })
            .order('turn_number', { ascending: true })
            .order('sequence', { ascending: true })
            .range(from, to) as unknown as PromiseLike<{ data: EventRow[] | null; error: { message: string } | null }>;
    })))).flat();

    const requestIds = [...new Set(events.map((event) => event.request_id).filter((id): id is string => !!id))];
    const logs = new Map<string, LogRow>();
    // One group at a time: a long conversation's payloads are heavy.
    for (const ids of chunks(requestIds, ID_CHUNK)) {
        const { data, error } = await db.from('ai_requests')
            .select('request_id, model, request_payload, response_payload')
            .eq('project_id', projectId)
            // The same request can also log a memory search.
            .like('endpoint', '/v1/sessions/%')
            .in('request_id', ids);
        if (error) throw new Error(error.message);
        for (const row of (data ?? []) as LogRow[]) logs.set(row.request_id, row);
    }

    const resumed = new Set(events.filter((event) => event.event_type === 'turn.started' && event.resumed_from).map((event) => `${event.session_id}:${event.turn_number}`));
    const turns = new Map<string, ConversationTurn[]>(sessionIds.map((id) => [id, []]));
    for (const event of events) {
        const status = ENDED[event.event_type as keyof typeof ENDED];
        if (!status) continue;
        const log = event.request_id ? logs.get(event.request_id) : undefined;
        const text = log ? turnText(log, options.textLimit ?? RUN_TEXT_LIMIT) : { prompt: null, reply: null };
        turns.get(event.session_id)?.push({
            turn: event.turn_number,
            at: event.created_at,
            status,
            // A resumed turn is sent the same message again; it was already said.
            prompt: resumed.has(`${event.session_id}:${event.turn_number}`) || !text.prompt ? null : withoutCatchUpNote(text.prompt),
            reply: text.reply,
            error: status === 'failed' ? event.error ?? 'The turn failed.' : null,
            model: log?.model || null,
        });
    }
    return turns;
}

/** How many turns failed, for the sessions where any did. */
export async function countFailedTurns(db: Admin, sessionIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (sessionIds.length === 0) return counts;
    const rows = await fetchAllRows<{ session_id: string }>((from, to) => db.from('session_events')
        .select('session_id').in('session_id', sessionIds).eq('event_type', 'turn.failed')
        .order('id', { ascending: true }).range(from, to));
    for (const row of rows) counts.set(row.session_id, (counts.get(row.session_id) ?? 0) + 1);
    return counts;
}

// ── Export ──

export type ConversationExportFormat = 'jsonl' | 'csv';
export const CSV_HEADER = 'conversation_id,customer,source,turn,time,role,message,status,model\r\n';

/**
 * One line of a training file: {"messages":[{role,content},…]}, the shape
 * fine-tuning and eval tools read. Ends on the agent's last answer, and is
 * empty when there is no answered message to learn from.
 */
export function conversationJsonl(turns: ConversationTurn[]): string {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    const add = (role: 'user' | 'assistant', content: string) => {
        const last = messages.at(-1);
        // Training files alternate; a reply that carried on after an approval is one reply.
        if (last?.role === role) last.content += `\n\n${content}`;
        else messages.push({ role, content });
    };
    for (const turn of turns) {
        // A failed turn taught the agent nothing: neither the question nor the error belongs.
        if (turn.status === 'failed') continue;
        if (turn.prompt) add('user', turn.prompt);
        if (turn.reply) add('assistant', turn.reply);
    }
    while (messages.at(-1)?.role === 'user') messages.pop();
    while (messages[0]?.role === 'assistant') messages.shift();
    return messages.length ? `${JSON.stringify({ messages })}\n` : '';
}

function csvCell(value: string | number | null): string {
    const text = value == null ? '' : String(value);
    // Customers write these: a spreadsheet must not run one as a formula.
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A row per message, failed turns included. */
export function conversationCsv(conversation: AgentConversation, customer: string, turns: ConversationTurn[]): string {
    const row = (turn: ConversationTurn, role: string, message: string) =>
        `${[conversation.id, customer, conversation.preview ? 'preview' : conversation.source, turn.turn, turn.at, role, message, turn.status, turn.model].map(csvCell).join(',')}\r\n`;
    return turns.map((turn) => [
        turn.prompt ? row(turn, 'user', turn.prompt) : '',
        turn.reply ? row(turn, 'assistant', turn.reply) : '',
        turn.error ? row(turn, 'error', turn.error) : '',
    ].join('')).join('');
}
