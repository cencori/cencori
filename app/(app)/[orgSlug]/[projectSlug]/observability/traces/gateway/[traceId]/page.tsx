'use client';

import { use } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ExternalLink } from 'lucide-react';
import { useProjectIdBySlug } from '@/lib/hooks/useQueries';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/audit/StatusBadge';
import { KV } from '@/components/observability/panel-ui';
import { SessionStatusBadge, formatDuration, formatSessionCost, formatSessionTime } from '@/components/sessions/session-ui';
import type { GatewayTraceCall } from '@/app/api/projects/[projectId]/traces/[traceId]/route';
import { cn } from '@/lib/utils';

// A gateway trace: the model calls a caller grouped with X-Cencori-Trace-Id, as a conversation
// read top to bottom (what the user said, what came back), with the trace's summary on the right.
// Each call opens in full in Request logs.

interface PageProps {
    params: Promise<{ orgSlug: string; projectSlug: string; traceId: string }>;
}

interface TraceDetail {
    trace: {
        id: string; name: string | null; end_users: string[]; tags: string[]; status: string;
        calls: number; failed_calls: number; cost_usd: number; tokens: number;
        started_at: string; updated_at: string; truncated: boolean; applied_time_range: string;
    };
    calls: GatewayTraceCall[];
}

export default function GatewayTracePage({ params }: PageProps) {
    const { orgSlug, projectSlug, traceId: rawTraceId } = use(params);
    let traceId = rawTraceId;
    try { traceId = decodeURIComponent(rawTraceId); } catch { /* not encoded */ }
    const pathname = usePathname();
    const base = pathname.replace(/\/traces\/gateway\/.*$/, '');
    const logsHref = (q: Record<string, string>) => `${base}/request-logs?${new URLSearchParams({ range: '30d', ...q })}`;
    const { data: projectId, isLoading: projectLoading } = useProjectIdBySlug(orgSlug, projectSlug);

    const { data, isLoading, error } = useQuery<TraceDetail>({
        queryKey: ['gateway-trace', projectId, traceId],
        queryFn: async ({ signal }) => {
            const res = await fetch(`/api/projects/${projectId}/traces/${encodeURIComponent(traceId)}`, { signal });
            if (res.status === 404) throw new Error('No calls found for this trace in the history your plan keeps.');
            if (!res.ok) throw new Error('Could not load this trace.');
            return res.json();
        },
        enabled: Boolean(projectId),
        staleTime: 30_000,
    });

    if (!projectLoading && !projectId) return <p className="py-16 text-center text-sm text-muted-foreground">Project not found</p>;

    const t = data?.trace;
    const durationMs = t ? Date.parse(t.updated_at) - Date.parse(t.started_at) : null;

    return (
        <div className="grid min-h-0 w-full flex-1 lg:grid-cols-[minmax(0,1fr)_360px]">
            <section className="flex min-h-0 min-w-0 flex-col">
                <div className="flex shrink-0 items-center gap-2 border-b border-border/50 px-3 py-2">
                    <Link href={`${base}/traces`} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                        <ChevronLeft className="h-3.5 w-3.5" /> Traces
                    </Link>
                    <span className="text-xs text-muted-foreground">/</span>
                    <span className="min-w-0 truncate font-mono text-xs">{t?.name ?? traceId}</span>
                    {t && <span className="ml-auto"><SessionStatusBadge status={t.status} /></span>}
                </div>

                <div className="min-h-0 flex-1 overflow-auto">
                    {isLoading || projectLoading ? (
                        <div className="space-y-3 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
                    ) : error || !data ? (
                        <p className="py-16 text-center text-xs text-muted-foreground">{error instanceof Error ? error.message : 'Could not load this trace.'}</p>
                    ) : (
                        <ol className="divide-y divide-border/30">
                            {data.calls.map((c, i) => (
                                <li key={c.id} className="space-y-2 px-4 py-3">
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                        <span className="font-mono text-muted-foreground">#{i + 1}</span>
                                        <span className="font-mono text-muted-foreground">{formatSessionTime(c.created_at)}</span>
                                        <StatusBadge status={c.status as React.ComponentProps<typeof StatusBadge>['status']} variant="code" />
                                        <span className="min-w-0 truncate font-mono">{c.model}</span>
                                        <span className="ml-auto flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
                                            <span>{formatDuration(c.latency_ms)}</span>
                                            <span>{(Number(c.prompt_tokens) + Number(c.completion_tokens)).toLocaleString()} tok</span>
                                            <span>{formatSessionCost(Number(c.cost_usd ?? 0))}</span>
                                            <Link href={logsHref({ request: c.id, trace: traceId })} aria-label="Open in Request logs" className="hover:text-foreground">
                                                <ExternalLink className="h-3 w-3" />
                                            </Link>
                                        </span>
                                    </div>
                                    {c.input && (
                                        <p className="line-clamp-6 whitespace-pre-wrap break-words rounded-md border border-border/50 bg-muted/30 px-3 py-2 font-mono text-[11px]">{c.input}</p>
                                    )}
                                    {c.error_message ? (
                                        <p className="whitespace-pre-wrap break-words rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 font-mono text-[11px] text-red-600 dark:text-red-300">{c.error_message}</p>
                                    ) : c.output ? (
                                        <p className="line-clamp-6 whitespace-pre-wrap break-words px-3 py-1 font-mono text-[11px] text-muted-foreground">{c.output}</p>
                                    ) : null}
                                </li>
                            ))}
                            {t?.truncated && <li className="px-4 py-3 text-center text-xs text-muted-foreground">Showing the first {data.calls.length} calls of this trace.</li>}
                        </ol>
                    )}
                </div>
            </section>

            <aside className="min-h-0 min-w-0 space-y-3 overflow-y-auto border-t border-border/50 p-4 lg:border-l lg:border-t-0">
                {t ? (
                    <>
                        <div className="flex items-center gap-2">
                            <span className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">Gateway trace</span>
                        </div>
                        <KV rows={[
                            ['Trace ID', traceId, traceId],
                            t.name ? ['Name', t.name] : null,
                            ['Status', <SessionStatusBadge key="st" status={t.status} />],
                            t.end_users.length === 1 ? ['End user', t.end_users[0], t.end_users[0]] : t.end_users.length > 1 ? ['End users', `${t.end_users.length} users`] : null,
                            ['Calls', t.failed_calls ? `${t.calls} (${t.failed_calls} failed)` : String(t.calls)],
                            ['Duration', formatDuration(durationMs)],
                            ['Tokens', t.tokens.toLocaleString()],
                            ['Cost', formatSessionCost(t.cost_usd)],
                            ['Started', formatSessionTime(t.started_at)],
                        ]} />
                        {t.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {t.tags.map((tag) => (
                                    <Link key={tag} href={logsHref({ tag })} className="rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-muted/50">{tag}</Link>
                                ))}
                            </div>
                        )}
                        <div className="space-y-1.5">
                            <Link href={logsHref({ trace: traceId })} className={cn('flex items-center justify-between rounded-md border border-border/50 px-3 py-2 text-xs hover:bg-muted/40')}>
                                <span>This trace in Request logs</span><ExternalLink className="h-3 w-3 text-muted-foreground" />
                            </Link>
                            {t.end_users.length === 1 && (
                                <Link href={logsHref({ user: t.end_users[0] })} className="flex items-center justify-between rounded-md border border-border/50 px-3 py-2 text-xs hover:bg-muted/40">
                                    <span>Everything from this user</span><ExternalLink className="h-3 w-3 text-muted-foreground" />
                                </Link>
                            )}
                        </div>
                    </>
                ) : (
                    <Skeleton className="h-48 w-full" />
                )}
            </aside>
        </div>
    );
}
