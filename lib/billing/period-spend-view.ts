/**
 * The billing period's usage as the console and GET /v1/billing/current-period
 * show it: total spent so far, by category, meter and detail (model, app), and
 * by API endpoint, project and API key; where the period lands at its pace; and
 * the plan fee. Pure, so the console's demo data runs the same code.
 *
 * The rows come from usage_period_summary over the daily rollups
 * (database/brimble/8500_usage_billing.sql).
 */
import { CATEGORY_LABELS, USAGE_CATEGORIES, categoryOf, meterDefinition, type UsageCategory } from '@/lib/billing/meters';
import { periodProgress } from '@/lib/billing/period';

export type SummaryRow = {
    day?: string | null;
    meter?: string;
    category?: string;
    detail?: string;
    endpoint?: string;
    project_id?: string;
    api_key_id?: string;
    unit?: string;
    quantity?: number | string;
    amount_usd?: number | string;
    included_usd?: number | string;
    events?: number | string;
};

export interface PeriodState {
    period_key: string;
    starts: string;
    ends: string;
    anchored: boolean;
    spend_usd?: number | string;
    included_used_usd?: number | string;
    spending_cap_usd?: number | string | null;
    postpaid_enabled?: boolean;
    postpaid_paused?: boolean;
    unbilled_usd?: number | string;
    credit_limit_usd?: number | string;
}

export interface DetailLine { detail: string; quantity: number; amountUsd: number; events: number }
export interface MeterLine { meter: string; label: string; unit: string; quantity: number; amountUsd: number; events: number; details: DetailLine[] }
export interface CategoryLine { category: UsageCategory; label: string; amountUsd: number; meters: MeterLine[] }
export interface SourceLine { id: string; label: string; amountUsd: number; events: number }

export interface PeriodSpend {
    period: { key: string; starts: string; ends: string; anchored: boolean; daysElapsed: number; daysInPeriod: number };
    /** Everything usage cost this period, before included usage. */
    totalUsd: number;
    includedUsd: number;
    /** Total spent so far: usage beyond included usage. */
    spentUsd: number;
    /** Where spentUsd lands at the period's end at its pace; null in its first day. */
    projectedSpentUsd: number | null;
    includedAllowanceUsd: number;
    planUsd: number;
    categories: CategoryLine[];
    byEndpoint: SourceLine[];
    byProject: SourceLine[];
    byApiKey: SourceLine[];
    postpaid: { enabled: boolean; paused: boolean; unbilledUsd: number; creditLimitUsd: number };
    spendingCapUsd: number | null;
}

const round = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => Number(v) || 0;

function groupSources(rows: SummaryRow[], key: 'endpoint' | 'project_id' | 'api_key_id', names: Record<string, string>, empty: string): SourceLine[] {
    const map = new Map<string, SourceLine>();
    for (const row of rows) {
        const id = (row[key] as string | undefined) || '';
        const line = map.get(id) ?? { id, label: id ? names[id] ?? id : empty, amountUsd: 0, events: 0 };
        line.amountUsd += num(row.amount_usd);
        line.events += num(row.events);
        map.set(id, line);
    }
    return [...map.values()]
        .map((l) => ({ ...l, amountUsd: round(l.amountUsd) }))
        .sort((a, b) => b.amountUsd - a.amountUsd || b.events - a.events);
}

export function buildPeriodSpend(input: {
    state: PeriodState;
    rows: SummaryRow[];
    includedAllowanceUsd: number;
    planUsd: number;
    projectNames?: Record<string, string>;
    apiKeyNames?: Record<string, string>;
    now?: Date;
}): PeriodSpend {
    const now = input.now ?? new Date();
    const rows = input.rows ?? [];

    const categories = new Map<UsageCategory, CategoryLine>();
    for (const row of rows) {
        const meterId = row.meter || 'other.usage';
        const def = meterDefinition(meterId);
        const category = (USAGE_CATEGORIES as readonly string[]).includes(row.category ?? '') ? (row.category as UsageCategory) : categoryOf(meterId);
        const cat = categories.get(category) ?? { category, label: CATEGORY_LABELS[category], amountUsd: 0, meters: [] };
        let meter = cat.meters.find((m) => m.meter === meterId);
        if (!meter) {
            meter = { meter: meterId, label: def.label, unit: row.unit || def.unit, quantity: 0, amountUsd: 0, events: 0, details: [] };
            cat.meters.push(meter);
        }
        const amount = num(row.amount_usd);
        meter.quantity += num(row.quantity);
        meter.amountUsd += amount;
        meter.events += num(row.events);
        const detailName = row.detail || '';
        if (detailName) {
            let detail = meter.details.find((d) => d.detail === detailName);
            if (!detail) { detail = { detail: detailName, quantity: 0, amountUsd: 0, events: 0 }; meter.details.push(detail); }
            detail.quantity += num(row.quantity);
            detail.amountUsd += amount;
            detail.events += num(row.events);
        }
        cat.amountUsd += amount;
        categories.set(category, cat);
    }

    const categoryLines = [...categories.values()]
        .map((c) => ({
            ...c,
            amountUsd: round(c.amountUsd),
            meters: c.meters
                .map((m) => ({
                    ...m,
                    amountUsd: round(m.amountUsd),
                    details: m.details.map((d) => ({ ...d, amountUsd: round(d.amountUsd) })).sort((a, b) => b.amountUsd - a.amountUsd || b.quantity - a.quantity),
                }))
                .sort((a, b) => b.amountUsd - a.amountUsd || b.events - a.events),
        }))
        .sort((a, b) => b.amountUsd - a.amountUsd);

    const totalUsd = round(rows.reduce((sum, r) => sum + num(r.amount_usd), 0));
    const includedUsd = round(rows.reduce((sum, r) => sum + num(r.included_usd), 0));
    const spentUsd = round(Math.max(0, totalUsd - includedUsd));

    const starts = new Date(input.state.starts);
    const ends = new Date(input.state.ends);
    const { daysElapsed, daysInPeriod } = periodProgress({ starts, ends }, now);
    const current = now >= starts && now < ends;
    const projectedTotal = current && daysElapsed >= 1 ? Math.max(totalUsd, (totalUsd / daysElapsed) * daysInPeriod) : null;
    const projectedSpentUsd = projectedTotal === null
        ? null
        : round(Math.max(spentUsd, projectedTotal - Math.max(input.includedAllowanceUsd, includedUsd)));

    const capRaw = input.state.spending_cap_usd;
    return {
        period: {
            key: input.state.period_key,
            starts: input.state.starts,
            ends: input.state.ends,
            anchored: Boolean(input.state.anchored),
            daysElapsed: round(daysElapsed),
            daysInPeriod,
        },
        totalUsd,
        includedUsd,
        spentUsd,
        projectedSpentUsd,
        includedAllowanceUsd: input.includedAllowanceUsd,
        planUsd: input.planUsd,
        categories: categoryLines,
        byEndpoint: groupSources(rows, 'endpoint', {}, 'Other'),
        byProject: groupSources(rows, 'project_id', input.projectNames ?? {}, 'No project'),
        byApiKey: groupSources(rows, 'api_key_id', input.apiKeyNames ?? {}, 'No API key (console, agents)'),
        postpaid: {
            enabled: Boolean(input.state.postpaid_enabled),
            paused: Boolean(input.state.postpaid_paused),
            unbilledUsd: round(num(input.state.unbilled_usd)),
            creditLimitUsd: round(num(input.state.credit_limit_usd)),
        },
        spendingCapUsd: capRaw === null || capRaw === undefined ? null : num(capRaw),
    };
}

/** The usage rows as CSV, one line per day, meter and source. */
export function usageCsv(rows: SummaryRow[], names: { projects?: Record<string, string>; apiKeys?: Record<string, string> } = {}): string {
    const header = ['day', 'category', 'meter', 'detail', 'endpoint', 'project', 'api_key', 'quantity', 'unit', 'events', 'amount_usd', 'included_usd'];
    const escape = (v: unknown) => {
        const text = String(v ?? '');
        return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [...rows]
        .sort((a, b) => String(a.day).localeCompare(String(b.day)) || num(b.amount_usd) - num(a.amount_usd))
        .map((r) => [
            r.day ?? '',
            CATEGORY_LABELS[categoryOf(r.meter)] ?? r.category,
            meterDefinition(r.meter ?? '').label,
            r.detail ?? '',
            r.endpoint ?? '',
            r.project_id ? names.projects?.[r.project_id] ?? r.project_id : '',
            r.api_key_id ? names.apiKeys?.[r.api_key_id] ?? r.api_key_id : '',
            num(r.quantity),
            r.unit ?? '',
            num(r.events),
            num(r.amount_usd).toFixed(6),
            num(r.included_usd).toFixed(6),
        ].map(escape).join(','));
    return [header.join(','), ...lines].join('\n') + '\n';
}

export interface FreeLine { label: string; detail: string | null; quantity: number; unit: string }

/** Usage that cost nothing (own keys, free models, agent runs themselves), for the breakdown's collapsed "Free usage" row. */
export function freeUsage(categories: CategoryLine[]): FreeLine[] {
    const lines: FreeLine[] = [];
    for (const category of categories) {
        for (const meter of category.meters) {
            if (meter.details.length === 0) {
                if (meter.amountUsd <= 0 && meter.quantity > 0) lines.push({ label: meter.label, detail: null, quantity: meter.quantity, unit: meter.unit });
                continue;
            }
            for (const d of meter.details) {
                if (d.amountUsd > 0 || d.quantity <= 0) continue;
                lines.push({ label: meter.label, detail: d.detail === meter.label ? null : d.detail, quantity: d.quantity, unit: meter.unit });
            }
        }
    }
    return lines;
}
