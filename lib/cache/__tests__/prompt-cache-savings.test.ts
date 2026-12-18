import { describe, expect, it } from 'vitest';
import { lagosDays, summarizePromptCache, type PromptCacheStatRow } from '@/lib/cache/prompt-cache-savings';

const row = (day: string, p: Partial<PromptCacheStatRow>): PromptCacheStatRow => ({
    day, model: 'claude-sonnet-5', provider: 'anthropic',
    cache_read_tokens: 0, cache_write_tokens: 0, uncached_prompt_tokens: 0, response_cache_saved_usd: 0, ...p,
});

describe('prompt caching summary', () => {
    const days = ['2026-12-11', '2026-12-12'];
    // $3 per million input, $0.30 cached, no markup.
    const rate = async () => ({ input: 0.003, cachedInput: 0.0003, markupPercent: 0 });

    it('prices cache reads at the gap between the input and cached rates, and adds response-cache savings', async () => {
        const summary = await summarizePromptCache([
            row('2026-12-11', { cache_read_tokens: 1_000_000, cache_write_tokens: 100_000, uncached_prompt_tokens: 900_000 }),
            row('2026-12-12', { model: null, provider: null, response_cache_saved_usd: '0.5' }),
        ], days, rate);
        expect(summary.saved_usd).toBeCloseTo(2.7 + 0.5, 6);
        expect(summary.hit_rate).toBeCloseTo(0.5, 6);
        expect(summary.days.map((d) => Number(d.saved_usd.toFixed(2)))).toEqual([2.7, 0.5]);
    });

    it('adds the markup, and counts nothing for a model with no cached rate or no price', async () => {
        const marked = await summarizePromptCache([row('2026-12-11', { cache_read_tokens: 1_000_000 })], days, async () => ({ input: 0.003, cachedInput: 0.0003, markupPercent: 20 }));
        expect(marked.saved_usd).toBeCloseTo(3.24, 6);
        const unpriced = await summarizePromptCache([row('2026-12-11', { cache_read_tokens: 1_000_000 })], days, async () => null);
        expect(unpriced.saved_usd).toBe(0);
        expect(unpriced.hit_rate).toBe(1);
        const noCachedRate = await summarizePromptCache([row('2026-12-11', { cache_read_tokens: 1_000_000 })], days, async () => ({ input: 0.003, markupPercent: 0 }));
        expect(noCachedRate.saved_usd).toBe(0);
    });

    it('has no hit rate without prompts, and ignores rows outside the window', async () => {
        const summary = await summarizePromptCache([row('2026-01-01', { cache_read_tokens: 5 })], days, rate);
        expect(summary.hit_rate).toBeNull();
        expect(summary.days).toHaveLength(2);
    });

    it('gives seven Lagos days ending today', () => {
        const out = lagosDays(7, new Date('2026-12-17T23:30:00Z'));
        expect(out).toHaveLength(7);
        expect(out[6]).toBe('2026-12-18');
        expect(out[0]).toBe('2026-12-12');
    });
});
