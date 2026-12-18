/**
 * The home "Prompt caching" card: hit rate and estimated savings over a window.
 *
 * - Hit rate: prompt tokens read from the provider's cache, over all prompt
 *   tokens (cache reads + cache writes + uncached).
 * - Saved: each cache read priced at the gap between the model's input rate and
 *   its cached rate (with Cencori's markup), plus what the response cache
 *   recorded saving when it answered without calling a model.
 *
 * Pure: the route passes the database rows and a rate lookup.
 */

export interface PromptCacheStatRow {
    day: string;
    model: string | null;
    provider: string | null;
    cache_read_tokens: number | string;
    cache_write_tokens: number | string;
    uncached_prompt_tokens: number | string;
    response_cache_saved_usd: number | string;
}

/** Per 1K tokens; markup in percent. Null when the model has no price. */
export type CacheRateLookup = (provider: string, model: string) => Promise<{ input: number; cachedInput?: number; markupPercent: number } | null>;

export interface PromptCacheDay {
    day: string;
    saved_usd: number;
    hit_rate: number | null;
}

export interface PromptCacheSummary {
    hit_rate: number | null;
    saved_usd: number;
    cache_read_tokens: number;
    prompt_tokens: number;
    days: PromptCacheDay[];
}

const n = (value: number | string | null | undefined) => {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

export async function summarizePromptCache(rows: PromptCacheStatRow[], days: string[], rateFor: CacheRateLookup): Promise<PromptCacheSummary> {
    const byDay = new Map(days.map((day) => [day, { reads: 0, total: 0, saved: 0 }]));
    const rates = new Map<string, Awaited<ReturnType<CacheRateLookup>>>();
    let reads = 0;
    let total = 0;
    let saved = 0;

    for (const row of rows) {
        const bucket = byDay.get(row.day);
        if (!bucket) continue;
        const responseSaved = n(row.response_cache_saved_usd);
        const rowReads = n(row.cache_read_tokens);
        const rowTotal = rowReads + n(row.cache_write_tokens) + n(row.uncached_prompt_tokens);
        let rowSaved = responseSaved;
        if (rowReads > 0 && row.provider && row.model) {
            const key = `${row.provider}:${row.model}`;
            if (!rates.has(key)) rates.set(key, await rateFor(row.provider, row.model).catch(() => null));
            const rate = rates.get(key);
            if (rate && rate.cachedInput !== undefined && rate.input > rate.cachedInput) {
                rowSaved += (rowReads / 1000) * (rate.input - rate.cachedInput) * (1 + Math.max(0, rate.markupPercent) / 100);
            }
        }
        bucket.reads += rowReads;
        bucket.total += rowTotal;
        bucket.saved += rowSaved;
        reads += rowReads;
        total += rowTotal;
        saved += rowSaved;
    }

    return {
        hit_rate: total > 0 ? reads / total : null,
        saved_usd: saved,
        cache_read_tokens: reads,
        prompt_tokens: total,
        days: days.map((day) => {
            const bucket = byDay.get(day)!;
            return { day, saved_usd: bucket.saved, hit_rate: bucket.total > 0 ? bucket.reads / bucket.total : null };
        }),
    };
}

/** The last `count` Africa/Lagos dates, oldest first (YYYY-MM-DD). */
export function lagosDays(count: number, now = new Date()): string[] {
    const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' });
    const days: string[] = [];
    for (let i = count - 1; i >= 0; i--) days.push(format.format(new Date(now.getTime() - i * 86_400_000)));
    return days;
}
