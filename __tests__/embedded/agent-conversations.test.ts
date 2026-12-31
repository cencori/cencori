import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

const state = vi.hoisted(() => ({ access: null as unknown, tables: {} as Record<string, Array<Record<string, unknown>>>, calls: [] as Array<[string, string, ...unknown[]]> }));
vi.mock('@/lib/require-project-access', () => ({ requireProjectAccess: vi.fn(async () => state.access) }));
// A small stand-in for the database that applies the filters these reads use.
vi.mock('@/lib/supabaseAdmin', () => ({
    createAdminClient: () => ({
        from: (table: string) => {
            let rows = [...(state.tables[table] ?? [])];
            const q: Record<string, unknown> = {};
            const step = (name: string, apply: (...args: never[]) => void) => { q[name] = (...args: never[]) => { state.calls.push([table, name, ...args]); apply(...args); return q; }; };
            step('select', () => {});
            step('eq', (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); });
            step('is', (c: string, v: unknown) => { rows = rows.filter((r) => (r[c] ?? null) === v); });
            step('gt', (c: string, v: number) => { rows = rows.filter((r) => (r[c] as number) > v); });
            step('gte', (c: string, v: string) => { rows = rows.filter((r) => (r[c] as string) >= v); });
            step('in', (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); });
            step('like', (c: string, v: string) => { rows = rows.filter((r) => String(r[c]).startsWith(v.replace('%', ''))); });
            step('order', (c: string, o: { ascending: boolean }) => { if (c === 'updated_at') rows.sort((a, b) => String(a[c]).localeCompare(String(b[c])) * (o.ascending ? 1 : -1)); });
            step('limit', (n: number) => { rows = rows.slice(0, n); });
            step('range', (a: number, b: number) => { rows = rows.slice(a, b + 1); });
            q.then = (resolve: (v: unknown) => void) => resolve({ data: rows, error: null });
            return q;
        },
    }),
}));

import { conversationCsv, conversationJsonl, type AgentConversation, type ConversationTurn } from '@/lib/embedded/agent-conversations';
import { GET as list } from '@/app/api/projects/[projectId]/embedded-agents/[agentId]/conversations/route';
import { GET as detail } from '@/app/api/projects/[projectId]/embedded-agents/[agentId]/conversations/[sessionId]/route';
import { GET as exportFile } from '@/app/api/projects/[projectId]/embedded-agents/[agentId]/conversations/export/route';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const OLD = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const UNUSED = '55555555-5555-4555-8555-555555555555';
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const session = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: 'p1', agent_id: 'a1', installation_id: 'i1', tenant_id: 't1', metadata: { source: 'widget' }, last_turn_number: 1, created_at: ago(1), updated_at: ago(1), ...over });
const event = (session_id: string, turn_number: number, event_type: string, over: Record<string, unknown> = {}) => ({ session_id, turn_number, event_type, created_at: ago(1), request_id: null, resumed_from: null, error: null, ...over });
const log = (request_id: string, prompt: string, reply: string | null, over: Record<string, unknown> = {}) => ({ request_id, project_id: 'p1', endpoint: '/v1/sessions/:id/turns', model: 'm', request_payload: { messages: [{ role: 'user', content: prompt }] }, response_payload: reply === null ? null : { content: reply }, ...over });
const turn = (over: Partial<ConversationTurn>): ConversationTurn => ({ turn: 1, at: '2026-12-29T03:47:00Z', status: 'completed', prompt: null, reply: null, error: null, model: null, ...over });
const get = (path = '') => new Request(`http://localhost/x${path}`);
const params = (extra = {}) => ({ params: Promise.resolve({ projectId: 'p1', agentId: 'a1', ...extra }) }) as never;

beforeEach(() => {
    state.calls = [];
    state.access = { ok: true, subscriptionTier: 'pro' };
    state.tables = {
        agent_installations: [{ id: 'i1', project_id: 'p1', agent_id: 'a1' }, { id: 'i9', project_id: 'p1', agent_id: 'a9' }],
        platform_tenants: [{ id: 't1', project_id: 'p1', name: 'Website visitors' }],
        sessions: [
            session(A, { last_turn_number: 2, updated_at: ago(1) }),
            session(B, { agent_id: null, updated_at: ago(0) }),
            session(OLD, { updated_at: ago(60) }),
            session(OTHER, { agent_id: null, installation_id: 'i9' }),
            session(UNUSED, { last_turn_number: 0 }),
        ],
        session_events: [
            event(A, 1, 'turn.started'), event(A, 1, 'turn.completed', { request_id: 'r1' }),
            event(A, 2, 'turn.started'), event(A, 2, 'turn.failed', { request_id: 'r2', error: 'Model busy' }),
            event(B, 1, 'turn.started'), event(B, 1, 'turn.completed', { request_id: 'r3' }),
        ],
        ai_requests: [log('r1', 'homeschool', 'Which grade?'), log('r1', 'a memory search', null, { endpoint: 'memory/search' }), log('r2', 'and?', null), log('r3', 'hi', 'Hello')],
    };
});

describe('conversations list', () => {
    it('is one row per session, latest first, including sessions known only by installation', async () => {
        const body = await (await list(get(), params())).json();
        expect(body.conversations.map((c: AgentConversation) => c.id)).toEqual([B, A, OLD]);
        expect(body.conversations[1]).toMatchObject({ turns: 2, failed: 1, first_message: 'homeschool' });
        expect(body.has_more).toBe(false);
    });

    it('pages', async () => {
        const body = await (await list(get('?limit=1&offset=1'), params())).json();
        expect(body.conversations.map((c: AgentConversation) => c.id)).toEqual([A]);
        expect(body.has_more).toBe(true);
    });

    it('reads nothing for someone outside the project', async () => {
        state.access = { ok: false, response: NextResponse.json({}, { status: 404 }) };
        expect((await list(get(), params())).status).toBe(404);
        expect((await detail(get(), params({ sessionId: A }))).status).toBe(404);
        expect((await exportFile(get(), params())).status).toBe(404);
        expect(state.calls).toEqual([]);
    });
});

describe('one conversation', () => {
    it('has every message in order, and says why one failed', async () => {
        const body = await (await detail(get(), params({ sessionId: A }))).json();
        expect(body.turns).toMatchObject([{ prompt: 'homeschool', reply: 'Which grade?' }, { prompt: 'and?', status: 'failed', error: 'Model busy' }]);
    });

    it("is not found when it is another agent's, or not an id", async () => {
        expect((await detail(get(), params({ sessionId: OTHER }))).status).toBe(404);
        expect((await detail(get(), params({ sessionId: 'x' }))).status).toBe(404);
    });

    it('never shows text the log did not keep', async () => {
        state.tables.ai_requests = [{ ...log('r1', '', null), request_payload: {} }];
        const body = await (await detail(get(), params({ sessionId: A }))).json();
        expect(body.turns[0]).toMatchObject({ prompt: null, reply: null });
    });

    it('does not repeat the message of a turn that carried on after an approval', async () => {
        state.tables.session_events[2] = event(A, 2, 'turn.started', { resumed_from: '1' });
        const body = await (await detail(get(), params({ sessionId: A }))).json();
        expect(body.turns[1].prompt).toBeNull();
    });
});

describe('export', () => {
    it('writes one conversation as a training line, without the failed turn', async () => {
        const res = await exportFile(get(`?session_id=${A}`), params());
        expect(res.headers.get('Content-Disposition')).toContain('conversation-11111111.jsonl');
        expect(JSON.parse(await res.text())).toEqual({ messages: [{ role: 'user', content: 'homeschool' }, { role: 'assistant', content: 'Which grade?' }] });
    });

    it('writes all of them, no further back than the plan keeps', async () => {
        const lines = (await (await exportFile(get(), params())).text()).trim().split('\n');
        expect(lines).toHaveLength(2);
        expect((await exportFile(get(`?session_id=${OLD}`), params())).status).toBe(404);
    });

    it('writes CSV with the customer and the failure', async () => {
        const text = await (await exportFile(get(`?format=csv&session_id=${A}`), params())).text();
        const lines = text.trim().split('\r\n');
        expect(lines).toHaveLength(5);
        expect(lines[1]).toContain(`${A},Website visitors,widget,1,`);
        expect(lines[4]).toContain('error,Model busy,failed');
    });

    it('carries on past a whole batch with nothing to write', async () => {
        const quiet = Array.from({ length: 25 }, (_, i) => session(`66666666-6666-4666-8666-${String(i).padStart(12, '0')}`, { updated_at: ago(0.5) }));
        state.tables.sessions = [...quiet, session(A, { updated_at: ago(2) })];
        expect((await (await exportFile(get(), params())).text()).trim().split('\n')).toHaveLength(1);
    });
});

describe('file shapes', () => {
    it('training lines start with the customer, alternate, and end on an answer', () => {
        const line = conversationJsonl([turn({ reply: 'Welcome' }), turn({ prompt: 'one' }), turn({ prompt: 'two', reply: 'a' }), turn({ reply: 'b' }), turn({ prompt: 'unanswered' })]);
        expect(JSON.parse(line).messages).toEqual([{ role: 'user', content: 'one\n\ntwo' }, { role: 'assistant', content: 'a\n\nb' }]);
        expect(conversationJsonl([turn({ prompt: 'hello?' })])).toBe('');
    });

    it('CSV quotes commas and never lets a message run as a formula', () => {
        const conversation = { id: A, source: 'widget', preview: false } as AgentConversation;
        const text = conversationCsv(conversation, 'Ada, Inc', [turn({ prompt: '=HYPERLINK("x")', reply: 'line\nbreak' })]);
        expect(text).toContain('"Ada, Inc"');
        expect(text).toContain(`"'=HYPERLINK(""x"")"`);
        expect(text).toContain('"line\nbreak"');
    });
});
