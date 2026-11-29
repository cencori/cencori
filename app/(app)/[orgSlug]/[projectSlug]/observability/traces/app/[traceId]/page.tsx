'use client';

import { use, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Search, X } from 'lucide-react';
import { useProjectIdBySlug } from '@/lib/hooks/useQueries';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { timeScale, type TraceSpan } from '@/lib/sessions/trace-spans';
import { KIND_LABEL, RowsView, TimelineView, spanDuration, stamp, type TraceViewKind } from '@/components/observability/trace-views';
import { Card, KV, Pre } from '@/components/observability/panel-ui';
import { SessionStatusBadge, formatDuration, formatSessionCost } from '@/components/sessions/session-ui';
import type { OtelTraceSummary, StoredSpan } from '@/lib/traces/view';
import { cn } from '@/lib/utils';

// An app's own trace (sent with cencori/observe or any OpenTelemetry exporter), in the same views
// as an agent session's: Timeline, Tree and Waterfall of its spans, a Spans tab listing them in
// order, and the selected span in full on the right.

interface PageProps {
    params: Promise<{ orgSlug: string; projectSlug: string; traceId: string }>;
}

interface TraceDetail {
    trace: OtelTraceSummary & { id: string };
    spans: TraceSpan[];
    rows: StoredSpan[];
    truncated: boolean;
}

interface SpanContent {
    span_id: string;
    kind: number;
    scope_name: string | null;
    status_message: string | null;
    input: string | null;
    output: string | null;
    attributes: Record<string, unknown>;
    events: Array<{ name: string; time: number | null; attributes: Record<string, unknown> }>;
    resource: Record<string, unknown>;
}

const TYPE_LABEL: Record<string, string> = {
    llm: 'Model call', embedding: 'Embedding', tool: 'Tool', agent: 'Agent', chain: 'Step',
    retriever: 'Retriever', reranker: 'Reranker', guardrail: 'Guardrail', other: 'Span',
};

// ── messages ────────────────────────────────────────────────────────────

type Message = { role?: string; content?: unknown; parts?: unknown; tool_calls?: Array<{ name?: string; arguments?: string; function?: { name?: string; arguments?: string } }> };

const ROLE_COLOR: Record<string, string> = { system: 'text-muted-foreground', user: 'text-blue-600 dark:text-blue-400', assistant: 'text-emerald-600 dark:text-emerald-400', tool: 'text-amber-700 dark:text-amber-400' };

function partText(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        return value.map((p) => {
            if (typeof p === 'string') return p;
            const o = p as Record<string, unknown> | null;
            const text = o?.text ?? o?.content;
            return typeof text === 'string' ? text : `[${(o?.type as string) ?? 'part'}]`;
        }).join('\n');
    }
    return JSON.stringify(value, null, 2);
}

/** A list of chat messages, when the value is one (as instrumentations record a model call). */
function asMessages(value: string | null): Message[] | null {
    if (!value) return null;
    try {
        const parsed = JSON.parse(value) as unknown;
        const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { messages?: unknown }).messages) ? (parsed as { messages: unknown[] }).messages : null;
        if (!list || !list.length) return null;
        const messages = list.filter((m): m is Message => Boolean(m) && typeof m === 'object' && ('role' in (m as object) || 'content' in (m as object)));
        return messages.length === list.length ? messages : null;
    } catch {
        return null;
    }
}

function Content({ value, empty }: { value: string | null; empty: string }) {
    const messages = asMessages(value);
    if (!messages) {
        let pretty: unknown = value;
        try { if (value) pretty = JSON.parse(value); } catch { /* plain text */ }
        return <Pre value={pretty} empty={empty} />;
    }
    return (
        <div className="max-h-[480px] space-y-2.5 overflow-auto">
            {messages.map((m, i) => (
                <div key={i}>
                    <p className={cn('mb-0.5 font-mono text-[10px] uppercase', ROLE_COLOR[m.role ?? ''] ?? 'text-muted-foreground')}>{m.role ?? 'message'}</p>
                    {partText(m.content ?? m.parts) && <p className="whitespace-pre-wrap break-words text-xs">{partText(m.content ?? m.parts)}</p>}
                    {m.tool_calls?.map((call, j) => (
                        <p key={j} className="mt-0.5 break-all font-mono text-[11px]">
                            <span className="text-amber-700 dark:text-amber-400">{call.name ?? call.function?.name}</span>({call.arguments ?? call.function?.arguments})
                        </p>
                    ))}
                </div>
            ))}
        </div>
    );
}

// ── detail panel ────────────────────────────────────────────────────────

function SpanSections({ projectId, traceId, spanId }: { projectId: string; traceId: string; spanId: string }) {
    const { data, isLoading, error } = useQuery<SpanContent>({
        queryKey: ['app-trace-span', projectId, traceId, spanId],
        queryFn: async ({ signal }) => {
            const res = await fetch(`/api/projects/${projectId}/otel-traces/${traceId}/spans/${spanId}`, { signal });
            if (!res.ok) throw new Error('Could not load this span.');
            return res.json();
        },
        staleTime: 5 * 60_000,
    });
    if (isLoading) return <Skeleton className="h-40 w-full" />;
    if (error || !data) return <p className="text-xs text-muted-foreground">{error instanceof Error ? error.message : 'Could not load this span.'}</p>;
    const attributeCount = Object.keys(data.attributes ?? {}).length;
    return (
        <>
            <Card title="Input" summary={data.input ? undefined : 'none'} defaultOpen><Content value={data.input} empty="Nothing was recorded as this span's input." /></Card>
            <Card title="Output" summary={data.output ? undefined : 'none'} defaultOpen><Content value={data.output} empty="Nothing was recorded as this span's output." /></Card>
            <Card title="Attributes" summary={`${attributeCount}`} defaultOpen={!data.input && !data.output && attributeCount > 0}><Pre value={data.attributes} empty="{}" /></Card>
            {data.events?.length > 0 && <Card title="Events" summary={`${data.events.length}`}><Pre value={data.events} /></Card>}
            <Card title="Resource" summary={data.scope_name ?? undefined}><Pre value={{ ...data.resource, ...(data.scope_name ? { 'instrumentation.scope': data.scope_name } : {}) }} empty="{}" /></Card>
        </>
    );
}

function DetailPanel({ data, span, projectId, onClose }: { data: TraceDetail; span: TraceSpan; projectId: string; onClose: () => void }) {
    const t = data.trace;
    const row = data.rows.find((r) => r.span_id === span.id);
    const isTop = span.parentId === null;
    const users = t.users.length === 1 ? t.users[0] : t.users.length > 1 ? `${t.users.length} users` : null;

    return (
        <div className="space-y-3">
            <div className="flex items-center gap-2">
                <span className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                    {row && !isTop ? TYPE_LABEL[row.span_type] ?? 'Span' : KIND_LABEL[span.kind]}
                </span>
                <span className="min-w-0 truncate font-mono text-xs">{span.name}</span>
                {!isTop && <button type="button" onClick={onClose} aria-label="Back to the trace" className="ml-auto text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>}
            </div>
            <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium"><span className={cn('h-2 w-2 rounded-full border', span.status === 'error' ? 'border-red-500 bg-red-500/30' : 'border-muted-foreground')} />Started</span>
                <span className="font-mono text-[11px] text-muted-foreground">{stamp(span.start)}</span>
            </div>

            {isTop && (
                <KV rows={[
                    ['Trace ID', `${t.id.slice(0, 16)}…`, t.id],
                    ['Status', <SessionStatusBadge key="st" status={t.status} />],
                    t.services.length ? ['Service', t.services.join(', ')] : null,
                    users ? ['User', users, t.users.length === 1 ? t.users[0] : undefined] : null,
                    t.sessions.length === 1 ? ['Session', t.sessions[0], t.sessions[0]] : null,
                    ['Duration', formatDuration(t.endedAt - t.startedAt)],
                    ['Spans', t.spans.toLocaleString()],
                    ['Model calls', String(t.modelCalls)],
                    t.modelCalls ? ['Tokens', `${t.inputTokens.toLocaleString()} → ${t.outputTokens.toLocaleString()}`] : null,
                    t.costUsd !== null ? ['Cost (est.)', formatSessionCost(t.costUsd)] : null,
                    t.models.length ? ['Model', t.models.join(', ')] : null,
                ]} />
            )}

            {row && (
                <KV rows={[
                    !isTop || t.syntheticRootId ? ['Type', TYPE_LABEL[row.span_type] ?? row.span_type] : null,
                    ['Span ID', row.span_id, row.span_id],
                    row.status_code === 2 ? ['Status', <SessionStatusBadge key="st" status="failed" />] : null,
                    ['Duration', formatDuration(spanDuration(span))],
                    row.model ? ['Model', row.model] : null,
                    row.provider ? ['Provider', row.provider] : null,
                    row.input_tokens !== null || row.output_tokens !== null ? ['Tokens', `${(row.input_tokens ?? 0).toLocaleString()} → ${(row.output_tokens ?? 0).toLocaleString()}`] : null,
                    row.cost_usd !== null ? ['Cost (est.)', formatSessionCost(Number(row.cost_usd))] : null,
                    row.agent_name ? ['Agent', row.agent_name] : null,
                    row.tool_name ? ['Tool', row.tool_name] : null,
                    !isTop && row.end_user_id ? ['User', row.end_user_id, row.end_user_id] : null,
                    !isTop && row.session_id ? ['Session', row.session_id, row.session_id] : null,
                    row.status_message ? ['Error', row.status_message] : null,
                ]} />
            )}

            {row && <SpanSections projectId={projectId} traceId={t.id} spanId={row.span_id} />}
        </div>
    );
}

// ── page ────────────────────────────────────────────────────────────────

export default function AppTracePage({ params }: PageProps) {
    const { orgSlug, projectSlug, traceId } = use(params);
    const pathname = usePathname();
    const listHref = pathname.replace(/\/app\/[^/]+\/?$/, '');
    const { data: projectId } = useProjectIdBySlug(orgSlug, projectSlug);
    const [tab, setTab] = useState<'trace' | 'spans'>('trace');
    const [view, setView] = useState<TraceViewKind>('timeline');
    const [query, setQuery] = useState('');
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const { data, isLoading, error } = useQuery<TraceDetail>({
        queryKey: ['app-trace', projectId, traceId],
        queryFn: async ({ signal }) => {
            const res = await fetch(`/api/projects/${projectId}/otel-traces/${encodeURIComponent(traceId)}`, { signal });
            if (res.status === 404) throw new Error('This trace is not in this project, or is older than your plan keeps.');
            if (!res.ok) throw new Error('Could not load this trace.');
            return res.json();
        },
        enabled: Boolean(projectId),
    });

    const spans = useMemo(() => data?.spans ?? [], [data]);
    const scale = useMemo(() => (spans.length ? timeScale(spans) : null), [spans]);
    const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return q ? spans.filter((s) => s.parentId === null || `${s.name} ${s.detail ?? ''}`.toLowerCase().includes(q)) : spans;
    }, [spans, query]);
    const selected = spans.find((s) => s.id === selectedId) ?? spans[0];
    const ordered = useMemo(() => [...spans].filter((s) => s.id !== data?.trace.syntheticRootId).sort((a, b) => a.start - b.start), [spans, data]);
    const rowOf = useMemo(() => new Map((data?.rows ?? []).map((r) => [r.span_id, r])), [data]);

    return (
        <div className="flex min-h-0 w-full flex-1 flex-col">
            {isLoading || !data ? (
                error ? <p className="px-5 py-16 text-center text-xs text-muted-foreground">{error instanceof Error ? error.message : 'Could not load this trace.'}</p>
                    : <div className="space-y-3 p-4"><Skeleton className="h-8 w-full" /><Skeleton className="h-[420px] w-full" /></div>
            ) : (
                <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_400px] lg:overflow-hidden">
                    <section className="flex min-w-0 flex-col border-b border-border/50 lg:min-h-0 lg:border-b-0 lg:border-r">
                        <div className="flex shrink-0 items-center gap-1 border-b border-border/50 px-3 py-2">
                            <Link
                                href={listHref}
                                aria-label="Back to traces"
                                title="Back to traces"
                                className="mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-border/70 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </Link>
                            {(['trace', 'spans'] as const).map((t) => (
                                <button key={t} type="button" onClick={() => setTab(t)} className={cn('rounded-md px-2.5 py-1 text-xs', tab === t ? 'bg-muted font-medium' : 'text-muted-foreground hover:text-foreground')}>
                                    {t === 'spans' ? `Spans (${ordered.length})` : 'Trace'}
                                </button>
                            ))}
                        </div>

                        <div className="min-h-0 flex-1 lg:overflow-y-auto">
                            {tab === 'trace' ? (
                                <>
                                    <div className="flex items-center gap-2 border-b border-border/50 px-3 py-2">
                                        <div className="relative flex-1">
                                            <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                                            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search spans..." className="h-8 pl-7 text-xs shadow-none" />
                                        </div>
                                        <Select value={view} onValueChange={(v) => setView(v as TraceViewKind)}>
                                            <SelectTrigger className="h-8 w-[130px] text-xs shadow-none"><SelectValue /></SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="timeline" className="text-xs">Timeline</SelectItem>
                                                <SelectItem value="tree" className="text-xs">Tree</SelectItem>
                                                <SelectItem value="waterfall" className="text-xs">Waterfall</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    {!scale ? (
                                        <p className="py-16 text-center text-xs text-muted-foreground">No spans.</p>
                                    ) : view === 'timeline' ? (
                                        <TimelineView spans={visible} scale={scale} selectedId={selected?.id ?? ''} onSelect={(s) => setSelectedId(s.id)} />
                                    ) : (
                                        <RowsView spans={visible} scale={scale} selectedId={selected?.id ?? ''} onSelect={(s) => setSelectedId(s.id)} tree={view === 'tree'} />
                                    )}
                                    {data.truncated && <p className="px-3 py-2 text-[11px] text-muted-foreground">Long trace: only the first 2,000 spans are shown.</p>}
                                </>
                            ) : (
                                <div>
                                    {ordered.map((s) => {
                                        const row = rowOf.get(s.id);
                                        return (
                                            <button key={s.id} type="button" onClick={() => setSelectedId(s.id)} className={cn('grid w-full grid-cols-[104px_88px_minmax(0,1fr)_64px] items-start gap-3 border-b border-border/30 px-3 py-1.5 text-left font-mono text-[11px] hover:bg-muted/40', s.id === selected?.id && 'bg-muted/50')}>
                                                <span className="text-muted-foreground">{stamp(s.start, false)}</span>
                                                <span className={s.status === 'error' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}>{(row ? TYPE_LABEL[row.span_type] : KIND_LABEL[s.kind])?.toUpperCase()}</span>
                                                <span className="break-words">{s.name}{s.detail ? <span className="text-muted-foreground"> · {s.detail}</span> : null}</span>
                                                <span className="text-right text-muted-foreground">{formatDuration(spanDuration(s))}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </section>

                    <aside className="min-w-0 p-4 lg:min-h-0 lg:overflow-y-auto">
                        {selected && projectId && <DetailPanel data={data} span={selected} projectId={projectId} onClose={() => setSelectedId(null)} />}
                    </aside>
                </div>
            )}
        </div>
    );
}
