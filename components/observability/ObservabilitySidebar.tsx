'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { replaceQuery, requestLogsQuery } from '@/lib/observability/queries';
import { Check, ChevronDown } from 'lucide-react';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import BinocularsIcon from '@hugeicons/core-free-icons/BinocularsIcon';
import LeftToRightListDashIcon from '@hugeicons/core-free-icons/LeftToRightListDashIcon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { FilterGroup, FilterOption, SessionFiltersPanel, useRangeChoice } from '@/components/sessions/SessionFilters';
import { supabase } from '@/lib/supabaseClient';
import { useProjectIdBySlug } from '@/lib/hooks/useQueries';
import {
    DEFAULT_REQUEST_LOG_RANGE, REQUEST_LOG_RANGES, REQUEST_LOG_STATUSES,
    hasActiveRequestLogFilters, readRequestLogFilters, writeRequestLogFilters, type RequestLogFilters,
} from '@/lib/observability/request-log-filters';

/**
 * Observability's part of the sidebar, in the way Vercel's Logs works: a
 * picker for what to look at (Traces, Request logs), then that source's own
 * filters. Each source keeps its filters in the URL; switching source starts
 * from that source's defaults.
 */

type Source = 'traces' | 'request-logs';

const SOURCES: Array<{ value: Source; label: string; description: string; icon: IconSvgElement }> = [
    { value: 'traces', label: 'Traces', description: 'Agent sessions, turn by turn', icon: BinocularsIcon },
    { value: 'request-logs', label: 'Request logs', description: 'Every model call through Cencori', icon: LeftToRightListDashIcon },
];

export function observabilitySource(pathname: string): Source | null {
    const match = pathname.match(/\/observability\/(traces|request-logs)(\/|$)/);
    return match ? (match[1] as Source) : null;
}

function SourcePicker({ base, current, onPick }: { base: string; current: Source; onPick: (source: Source) => void }) {
    const active = SOURCES.find((s) => s.value === current)!;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className="flex h-8 w-full items-center gap-2 rounded-md border border-border/70 bg-muted/30 p-2 text-left text-sm hover:bg-muted/50"
                >
                    <HugeiconsIcon icon={active.icon} className="!h-4 !w-4 shrink-0" />
                    <span className="flex-1 truncate">{active.label}</span>
                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={6} className="w-72 rounded-xl p-1">
                {SOURCES.map((s) => (
                    <DropdownMenuItem key={s.value} asChild className="cursor-pointer rounded-lg px-3 py-2">
                        <Link href={`${base}/${s.value}`} onClick={() => onPick(s.value)} className="flex items-start gap-3">
                            <HugeiconsIcon icon={s.icon} className="mt-0.5 !h-4 !w-4 shrink-0" />
                            <span className="min-w-0 flex-1">
                                <span className="block text-sm">{s.label}</span>
                                <span className="block text-xs text-muted-foreground">{s.description}</span>
                            </span>
                            {s.value === current && <Check className="mt-0.5 h-4 w-4 shrink-0" />}
                        </Link>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

interface ApiKeyOption { id: string; name: string; key_prefix: string }

/** Placeholder rows while a filter's options (models, keys) load; the filter itself is already there. */
function OptionSkeletons() {
    return (
        <div className="space-y-1.5 px-2 py-1">
            {[70, 55, 62].map((w) => <div key={w} className="h-3 animate-pulse rounded bg-muted" style={{ width: `${w}%` }} />)}
        </div>
    );
}

function RequestLogFiltersPanel({ projectId, listPath }: { projectId?: string; listPath: string }) {
    // The Request logs list's address, even while the sidebar shows ahead of a navigation.
    const pathname = listPath;
    const queryClient = useQueryClient();
    const searchParams = useSearchParams();
    const filters = readRequestLogFilters(searchParams);
    const [open, setOpen] = useState<Record<string, boolean>>({ timeline: true, status: true, model: false, key: false, tagged: false });
    const rangeChoice = useRangeChoice();
    const flip = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));

    // Open a group that has a filter set, so the choice is visible.
    useEffect(() => {
        setOpen((o) => ({
            ...o,
            model: o.model || Boolean(filters.model),
            key: o.key || Boolean(filters.key),
            tagged: o.tagged || Boolean(filters.user || filters.trace || filters.tag),
        }));
    }, [filters.model, filters.key, filters.user, filters.trace, filters.tag]);

    // The URL changes in place (no server round trip); the page's list reads it.
    const update = (next: RequestLogFilters) => replaceQuery(pathname, writeRequestLogFilters(next));
    // Hovering an option loads its results, so the click finds them ready.
    const prefetch = (next: RequestLogFilters) => {
        if (projectId) void queryClient.prefetchInfiniteQuery(requestLogsQuery(projectId, next));
    };

    const { data: models = [], isLoading: modelsLoading } = useQuery<string[]>({
        queryKey: ['log-models', projectId, filters.range],
        queryFn: async () => {
            const res = await fetch(`/api/projects/${projectId}/logs/models?time_range=${filters.range}`);
            if (!res.ok) return [];
            return ((await res.json()).models ?? []) as string[];
        },
        enabled: Boolean(projectId),
        staleTime: 60_000,
    });
    const { data: keys = [], isLoading: keysLoading } = useQuery<ApiKeyOption[]>({
        queryKey: ['api-keys-filter', projectId],
        queryFn: async () => {
            const { data } = await supabase.from('api_keys').select('id, name, key_prefix').eq('project_id', projectId).is('revoked_at', null);
            return (data as ApiKeyOption[]) ?? [];
        },
        enabled: Boolean(projectId),
        staleTime: 60_000,
    });

    return (
        <div className="mt-4" data-copilot-spot="logs_filters">
            <div className="mb-1 flex items-center justify-between px-2">
                <span className="text-sm font-medium">Filters</span>
                {hasActiveRequestLogFilters(filters) && (
                    <button type="button" onClick={() => update({ range: DEFAULT_REQUEST_LOG_RANGE, status: null, model: null, key: null, user: null, trace: null, tag: null, q: '' })} className="text-xs text-muted-foreground hover:text-foreground">
                        Reset
                    </button>
                )}
            </div>
            <FilterGroup title="Timeline" open={open.timeline} onToggle={() => flip('timeline')}>
                {REQUEST_LOG_RANGES.map((r) => {
                    const choice = rangeChoice(r.value, () => update({ ...filters, range: r.value }));
                    return (
                        <FilterOption key={r.value} radio selected={filters.range === r.value} label={r.label} lock={choice.lock} onClick={choice.onClick}
                            onHover={choice.lock ? choice.onHover : () => prefetch({ ...filters, range: r.value })} />
                    );
                })}
            </FilterGroup>
            <FilterGroup title="Status" count={filters.status ? 1 : 0} open={open.status} onToggle={() => flip('status')}>
                <FilterOption radio selected={!filters.status} label="All statuses" onClick={() => update({ ...filters, status: null })} onHover={() => prefetch({ ...filters, status: null })} />
                {REQUEST_LOG_STATUSES.map((s) => (
                    <FilterOption key={s.value} radio selected={filters.status === s.value} label={s.label} onClick={() => update({ ...filters, status: s.value })} onHover={() => prefetch({ ...filters, status: s.value })} />
                ))}
            </FilterGroup>
            <FilterGroup title="Model" count={filters.model ? 1 : 0} open={open.model} onToggle={() => flip('model')}>
                <FilterOption radio selected={!filters.model} label="All models" onClick={() => update({ ...filters, model: null })} onHover={() => prefetch({ ...filters, model: null })} />
                {models.map((m) => (
                    <FilterOption key={m} radio selected={filters.model === m} label={m} onClick={() => update({ ...filters, model: m })} onHover={() => prefetch({ ...filters, model: m })} />
                ))}
                {modelsLoading && <OptionSkeletons />}
                {!modelsLoading && models.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No models in this range.</p>}
            </FilterGroup>
            <FilterGroup
                title="User, trace & tag"
                count={[filters.user, filters.trace, filters.tag].filter(Boolean).length}
                open={open.tagged}
                onToggle={() => flip('tagged')}
            >
                {/* Set by callers with X-Cencori-User-Id (or the body's `user`), X-Cencori-Trace-Id and X-Cencori-Tags. */}
                <TextFilter label="End user" value={filters.user} onChange={(user) => update({ ...filters, user })} />
                <TextFilter label="Trace ID" value={filters.trace} onChange={(trace) => update({ ...filters, trace })} />
                <TextFilter label="Tag" value={filters.tag} onChange={(tag) => update({ ...filters, tag: tag?.toLowerCase() ?? null })} />
            </FilterGroup>
            <FilterGroup title="API key" count={filters.key ? 1 : 0} open={open.key} onToggle={() => flip('key')}>
                <FilterOption radio selected={!filters.key} label="All keys" onClick={() => update({ ...filters, key: null })} onHover={() => prefetch({ ...filters, key: null })} />
                {keysLoading && <OptionSkeletons />}
                {keys.map((k) => (
                    <FilterOption key={k.id} radio selected={filters.key === k.id} label={`${k.name} (${k.key_prefix}…)`} onClick={() => update({ ...filters, key: k.id })} onHover={() => prefetch({ ...filters, key: k.id })} />
                ))}
            </FilterGroup>
        </div>
    );
}

/** An exact-match filter typed in by hand: applied on Enter or when the field loses focus. */
function TextFilter({ label, value, onChange }: { label: string; value: string | null; onChange: (next: string | null) => void }) {
    const [draft, setDraft] = useState(value ?? '');
    useEffect(() => setDraft(value ?? ''), [value]);
    const apply = () => {
        const next = draft.trim() || null;
        if (next !== value) onChange(next);
    };
    return (
        <label className="block px-2 py-1">
            <span className="mb-1 block text-[11px] text-muted-foreground">{label}</span>
            <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={apply}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }}
                placeholder="Any"
                className="h-7 w-full rounded-md border border-border/60 bg-transparent px-2 font-mono text-xs outline-none placeholder:text-muted-foreground/60 focus:border-border"
            />
        </label>
    );
}

export function ObservabilitySidebar({ base, orgSlug, projectSlug }: { base: string; orgSlug: string; projectSlug: string }) {
    const pathname = usePathname();
    const routeSource = observabilitySource(pathname);
    // The source picked in the picker, shown straight away while its page loads.
    const [pending, setPending] = useState<Source | null>(null);
    useEffect(() => {
        if (pending && routeSource === pending) setPending(null);
    }, [pending, routeSource]);
    // Arriving from elsewhere in the console, the Observability link opens Traces:
    // show its filters now, not once the page has loaded.
    const source = pending ?? routeSource ?? 'traces';
    const { data: projectId } = useProjectIdBySlug(orgSlug, projectSlug);
    // Filters belong to the lists; a single trace's page shows none.
    const onDetail = !pending && /\/observability\/(traces|request-logs)\/[^/]+/.test(pathname);
    const listPath = `${base}/${source}`;

    return (
        <div className="pt-1">
            <SourcePicker base={base} current={source} onPick={(next) => { if (next !== routeSource) setPending(next); }} />
            {!onDetail && (source === 'traces'
                ? <SessionFiltersPanel projectId={projectId} listPath={listPath} />
                : <RequestLogFiltersPanel projectId={projectId ?? undefined} listPath={listPath} />)}
        </div>
    );
}
