import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { decodeOtlpJson } from '@/lib/traces/otlp';
import { spansToRows } from '@/lib/traces/ingest';
import { otelTrace, type StoredSpan } from '@/lib/traces/view';
import capture from '@/lib/traces/__tests__/fixtures/cencori-observe-node.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({ usePathname: () => '/acme/support/observability/traces/app/x' }));
vi.mock('@/lib/hooks/useQueries', () => ({ useProjectIdBySlug: () => ({ data: 'project-1', isLoading: false }) }));

const { default: AppTracePage } = await import('../page');

// The real cencori/observe export (two OpenAI calls and an Anthropic call inside a trace() step),
// stored and served the way the API routes do.
const { rows } = spansToRows(decodeOtlpJson(capture), { projectId: 'project-1', apiKeyId: null });
rows.find((r) => r.provider === 'anthropic')!.cost_usd = 0.000123;
const traceId = rows[0].trace_id;
const { spans, summary } = otelTrace(rows as unknown as StoredSpan[]);
const detail = { trace: { id: traceId, ...summary }, spans, rows, truncated: false };

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const fetchMock = vi.fn(async (url: string) => {
    const span = /\/spans\/([0-9a-f]{16})$/.exec(url);
    if (span) {
        const row = rows.find((r) => r.span_id === span[1])!;
        return new Response(JSON.stringify({ ...row }), { status: 200 });
    }
    return new Response(JSON.stringify(detail), { status: 200 });
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function renderPage() {
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const params = Promise.resolve({ orgSlug: 'acme', projectSlug: 'support', traceId });
    await act(async () => {
        root!.render(
            <QueryClientProvider client={client}>
                <Suspense fallback={null}><AppTracePage params={params} /></Suspense>
            </QueryClientProvider>,
        );
    });
    await settle();
    await settle();
    return host;
}

afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
    fetchMock.mockClear();
});

describe('an app trace in the trace view', () => {
    it('draws its spans and the trace summary', async () => {
        const page = await renderPage();
        expect(fetchMock.mock.calls[0][0]).toBe(`/api/projects/project-1/otel-traces/${traceId}`);
        const text = page.textContent ?? '';
        expect(text).toContain('answer-ticket');
        expect(text.match(/OpenAI Chat Completions/g)?.length).toBeGreaterThanOrEqual(2);
        expect(text).toContain('Anthropic Messages');
        // The summary of the trace, on the right.
        expect(text).toContain('support-bot');
        expect(text).toContain('user_42');
        expect(text).toContain('72 → 13');
        expect(text).toContain('gpt-4o-mini, claude-sonnet-4-5');
        // The root span's own input and output, loaded when shown.
        expect(text).toContain('ticket T-1');
    });

    it("opens a model call with its messages and reply", async () => {
        const page = await renderPage();
        const bar = [...page.querySelectorAll('button')].find((b) => b.textContent?.includes('Anthropic Messages'))!;
        await act(async () => { bar.click(); });
        await settle();
        const text = page.textContent ?? '';
        expect(text).toContain('Model call');
        expect(text).toContain('Say hi in French');
        expect(text).toContain('Bonjour!');
        expect(text).toContain('21 → 4');
        expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith(`/spans/${rows.find((r) => r.provider === 'anthropic')!.span_id}`))).toBe(true);
    });

    it('lists the spans in order on the Spans tab', async () => {
        const page = await renderPage();
        const tab = [...page.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Spans ('))!;
        expect(tab.textContent).toBe('Spans (4)');
        await act(async () => { tab.click(); });
        const text = page.textContent ?? '';
        expect(text.indexOf('MODEL CALL')).toBeGreaterThan(-1);
    });
});
