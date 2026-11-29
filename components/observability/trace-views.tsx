'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Minus, ZoomIn, ZoomOut } from 'lucide-react';
import { formatIdle, formatTick, niceTicks, packLanes, type SpanKind, type TimeScale, type TraceSpan } from '@/lib/sessions/trace-spans';
import { formatDuration } from '@/components/sessions/session-ui';
import { cn } from '@/lib/utils';

// The trace views every trace in Observability is drawn with (agent sessions and
// OpenTelemetry traces alike): Timeline, Tree and Waterfall of spans on one time
// axis, with idle gaps collapsed. They take TraceSpans (lib/sessions/trace-spans.ts)
// and know nothing about where the spans came from.

export type TraceViewKind = 'timeline' | 'tree' | 'waterfall';

// ── formatting ──────────────────────────────────────────────────────────

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export function stamp(ms: number, withDate = true): string {
    const d = new Date(ms);
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(Math.floor(d.getMilliseconds() / 10))}`;
    return withDate ? `${MONTHS[d.getMonth()]} ${pad(d.getDate())} ${time}` : time;
}

export function spanDuration(span: TraceSpan): number | null {
    return span.end === null ? null : span.end - span.start;
}

export const BAR_STYLE: Record<SpanKind, string> = {
    session: 'border-border bg-muted/40',
    generation: 'border-blue-500/40 bg-blue-500/10',
    tool: 'border-amber-500/40 bg-amber-500/10',
    handoff: 'border-violet-500/40 bg-violet-500/10',
    agent: 'border-emerald-500/40 bg-emerald-500/10',
    step: 'border-slate-500/40 bg-slate-500/10',
};
export const KIND_LABEL: Record<SpanKind, string> = { session: 'Trace', generation: 'Model call', tool: 'Tool', handoff: 'Handoff', agent: 'Agent', step: 'Step' };

// ── views ───────────────────────────────────────────────────────────────

export interface ViewProps {
    spans: TraceSpan[];
    scale: TimeScale;
    selectedId: string;
    onSelect: (span: TraceSpan) => void;
}

/** Where a span sits on the axis, in percent. Exact width, no minimum padding. */
function placement(scale: TimeScale, s: TraceSpan) {
    const left = scale.x(s.start) * 100;
    const right = scale.x(s.end ?? Date.now()) * 100;
    return { left: `${left}%`, width: `${Math.max(0.25, right - left)}%` };
}

/**
 * The time ruler: ticks in the axis's time (active time; idle gaps count at
 * their collapsed length), with each collapsed gap shown as a labelled break.
 */
function Ruler({ scale, className }: { scale: TimeScale; className?: string }) {
    const ticks = niceTicks(scale.span).filter((t) => {
        const at = t / scale.span;
        return !scale.gaps.some((g) => at > g.at && at < g.at + g.width);
    });
    return (
        <div className={cn('relative h-6 border-b border-border/40', className)}>
            {ticks.map((t) => (
                <span key={t} className="absolute top-1.5 border-l border-border/60 pl-1 font-mono text-[10px] text-muted-foreground" style={{ left: `${(t / scale.span) * 100}%` }}>
                    {formatTick(t)}
                </span>
            ))}
            {labelledGaps(scale).map((g, i) => (
                <span key={`gap-${i}`} title={`${formatIdle(g.realMs)} between turns`} className="absolute top-1 whitespace-nowrap rounded bg-muted px-1 font-mono text-[9px] text-muted-foreground" style={{ left: `${g.at * 100}%` }}>
                    ⋯ {formatIdle(g.realMs)}
                </span>
            ))}
        </div>
    );
}

/**
 * Gaps that get a label on the ruler: close neighbours would overlap, so a
 * gap within 9% of the last labelled one keeps its band but not its label
 * (the band's tooltip still says how long it was).
 */
function labelledGaps(scale: TimeScale) {
    const shown: TimeScale['gaps'] = [];
    for (const g of [...scale.gaps].sort((a, b) => b.realMs - a.realMs)) {
        if (shown.every((s) => Math.abs(s.at - g.at) > 0.09)) shown.push(g);
    }
    return shown;
}

/** Collapsed idle gaps as hatched bands behind the bars. */
function GapBands({ scale }: { scale: TimeScale }) {
    return (
        <>
            {scale.gaps.map((g, i) => (
                <div
                    key={i}
                    aria-hidden
                    title={formatIdle(g.realMs)}
                    className="pointer-events-none absolute inset-y-0 border-x border-dashed border-border/60"
                    style={{
                        left: `${g.at * 100}%`,
                        width: `${g.width * 100}%`,
                        backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in srgb, var(--border) 70%, transparent) 4px 5px)',
                    }}
                />
            ))}
        </>
    );
}

export function TimelineView({ spans, scale, selectedId, onSelect }: ViewProps) {
    const [zoom, setZoom] = useState(1);
    const lanes = useMemo(() => packLanes(spans), [spans]);
    const pos = (s: TraceSpan) => placement(scale, s);
    return (
        <div className="relative">
            {/* Overview */}
            <div className="mx-3 mt-3 rounded border border-border/50 bg-muted/20 px-1 py-1.5">
                {lanes.map((lane, i) => (
                    <div key={i} className="relative my-[2px] h-[3px]">
                        {lane.map((s) => <div key={s.id} className={cn('absolute h-[3px] rounded-full', s.id === selectedId ? 'bg-blue-500' : 'bg-muted-foreground/40')} style={pos(s)} />)}
                    </div>
                ))}
            </div>
            <div className="overflow-x-auto px-3 pb-12">
                <div style={{ width: `${zoom * 100}%` }} className="min-w-full">
                    <Ruler scale={scale} className="mt-2" />
                    <div className="relative space-y-1 pt-2">
                        <GapBands scale={scale} />
                        {lanes.map((lane, i) => (
                            <div key={i} className="relative h-7">
                                {lane.map((s) => {
                                    const d = spanDuration(s);
                                    return (
                                        <button
                                            key={s.id} type="button" onClick={() => onSelect(s)} title={`${s.name} · ${formatDuration(d)}`}
                                            className={cn(
                                                'absolute top-0 h-7 overflow-hidden rounded border text-left text-[11px] transition-colors',
                                                BAR_STYLE[s.kind],
                                                s.id === selectedId && 'border-blue-500 bg-blue-500/20 ring-1 ring-blue-500',
                                                (s.status === 'error' || s.status === 'rejected') && 'border-red-500/60',
                                                s.end === null && 'animate-pulse',
                                            )}
                                            style={pos(s)}
                                        >
                                            {/* The label sits inside so a short bar stays exactly as wide as its time. */}
                                            <span className="flex h-full w-full min-w-0 items-center gap-1.5 px-2">
                                                <span className="truncate">{s.name}</span>
                                                <span className="ml-auto shrink-0 pl-1 font-mono text-[10px] text-muted-foreground">{formatDuration(d)}</span>
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                </div>
            </div>
            <div className="absolute bottom-3 right-3 flex overflow-hidden rounded-md border border-border/60 bg-background">
                <button type="button" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 2))} className="px-2 py-1.5 text-muted-foreground hover:text-foreground disabled:opacity-40"><ZoomOut className="h-3.5 w-3.5" /></button>
                <button type="button" aria-label="Reset zoom" onClick={() => setZoom(1)} className="border-x border-border/60 px-2 py-1.5 text-muted-foreground hover:text-foreground"><Minus className="h-3.5 w-3.5" /></button>
                <button type="button" aria-label="Zoom in" disabled={zoom >= 32} onClick={() => setZoom((z) => Math.min(32, z * 2))} className="px-2 py-1.5 text-muted-foreground hover:text-foreground disabled:opacity-40"><ZoomIn className="h-3.5 w-3.5" /></button>
            </div>
        </div>
    );
}

export function RowsView({ spans, scale, selectedId, onSelect, tree }: ViewProps & { tree: boolean }) {
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const hasChildren = useMemo(() => new Set(spans.map((s) => s.parentId).filter(Boolean) as string[]), [spans]);
    const rows = useMemo(() => {
        if (!tree) return [...spans].sort((a, b) => a.start - b.start || a.depth - b.depth);
        const hidden = new Set<string>();
        return spans.filter((s) => {
            if (s.parentId && (collapsed.has(s.parentId) || hidden.has(s.parentId))) { hidden.add(s.id); return false; }
            return true;
        });
    }, [spans, tree, collapsed]);

    return (
        <div>
            <div className="grid grid-cols-[minmax(0,45%)_minmax(0,1fr)_64px] border-b border-border/40">
                <span />
                <Ruler scale={scale} className="border-b-0" />
                <span />
            </div>
            {rows.map((s) => {
                const open = !collapsed.has(s.id);
                return (
                    <div
                        key={s.id} role="button" tabIndex={0} onClick={() => onSelect(s)}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelect(s); }}
                        className={cn('grid cursor-pointer grid-cols-[minmax(0,45%)_minmax(0,1fr)_64px] items-center border-b border-border/30 text-xs hover:bg-muted/40', s.id === selectedId && 'bg-muted/60')}
                    >
                        <div className="flex min-w-0 items-center gap-1.5 py-2 pr-2" style={{ paddingLeft: 8 + (tree ? s.depth * 18 : 0) }}>
                            {tree && hasChildren.has(s.id) ? (
                                <button type="button" aria-label={open ? 'Collapse' : 'Expand'} className="text-muted-foreground"
                                    onClick={(e) => { e.stopPropagation(); setCollapsed((prev) => { const next = new Set(prev); if (next.has(s.id)) next.delete(s.id); else next.add(s.id); return next; }); }}>
                                    {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                </button>
                            ) : tree ? <span className="w-3" /> : <span className={cn('h-1 w-1 shrink-0 rounded-full', s.id === selectedId ? 'bg-blue-500' : 'bg-muted-foreground/50')} />}
                            <span className="truncate">{s.name}</span>
                            {s.detail && <span className="truncate text-muted-foreground">{s.detail}</span>}
                        </div>
                        <div className="relative h-full py-3">
                            <GapBands scale={scale} />
                            <div className="absolute inset-x-0 top-1/2 h-px bg-border/50" />
                            <div
                                className={cn('absolute top-1/2 h-3 -translate-y-1/2 rounded-sm border', BAR_STYLE[s.kind], s.id === selectedId && 'border-blue-500 bg-blue-500/40', (s.status === 'error' || s.status === 'rejected') && 'border-red-500/60', s.end === null && 'animate-pulse')}
                                style={placement(scale, s)}
                            />
                        </div>
                        <span className="pr-3 text-right font-mono text-[11px] text-muted-foreground">{formatDuration(spanDuration(s))}</span>
                    </div>
                );
            })}
        </div>
    );
}

