import { describe, expect, it } from 'vitest';
import { buildPeriodSpend, usageCsv, type SummaryRow } from '@/lib/billing/period-spend-view';

const state = { period_key: '2026-11-21', starts: '2026-11-20T23:00:00Z', ends: '2026-12-20T23:00:00Z', anchored: true, postpaid_enabled: true, unbilled_usd: '12.5', credit_limit_usd: '50' };
const rows: SummaryRow[] = [
    { meter: 'models.tokens', category: 'models', detail: 'gpt-5', endpoint: '/v1/chat/completions', project_id: 'p1', api_key_id: 'k1', unit: 'tokens', quantity: 1000, amount_usd: '10', included_usd: '5', events: 4 },
    { meter: 'models.tokens', category: 'models', detail: 'claude · your key', endpoint: '/v1/messages', project_id: 'p1', unit: 'tokens', quantity: 500, amount_usd: 0, included_usd: 0, events: 2 },
    { meter: 'web.searches', category: 'web', endpoint: '/v1/web/search', project_id: 'p2', api_key_id: 'k1', unit: 'searches', quantity: 3, amount_usd: 4.5, included_usd: 0, events: 3 },
    { meter: 'runtime.runs', category: 'runtime', endpoint: 'runs.execute', project_id: 'p2', unit: 'runs', quantity: 7, amount_usd: 0, included_usd: 0, events: 7 },
];

describe('period spend', () => {
    const spend = buildPeriodSpend({
        state, rows, includedAllowanceUsd: 5, planUsd: 20,
        projectNames: { p1: 'Site', p2: 'Agent' }, apiKeyNames: { k1: 'Production' },
        now: new Date('2026-12-01T23:00:00Z'),
    });

    it('totals spent so far after included usage', () => {
        expect(spend).toMatchObject({ totalUsd: 14.5, includedUsd: 5, spentUsd: 9.5, planUsd: 20 });
        expect(spend.postpaid).toEqual({ enabled: true, paused: false, unbilledUsd: 12.5, creditLimitUsd: 50 });
    });

    it('groups categories → meters → details, $0 lines kept', () => {
        expect(spend.categories.map((c) => [c.label, c.amountUsd])).toEqual([['Models', 10], ['Web', 4.5], ['Agent runtime', 0]]);
        const tokens = spend.categories[0].meters[0];
        expect(tokens).toMatchObject({ label: 'Tokens', unit: 'tokens', quantity: 1500, amountUsd: 10, events: 6 });
        expect(tokens.details.map((d) => [d.detail, d.amountUsd])).toEqual([['gpt-5', 10], ['claude · your key', 0]]);
        expect(spend.categories[2].meters[0]).toMatchObject({ label: 'Agent runs', quantity: 7 });
    });

    it('groups the same usage by endpoint, project and API key, with names', () => {
        expect(spend.byEndpoint[0]).toMatchObject({ label: '/v1/chat/completions', amountUsd: 10 });
        expect(spend.byProject.map((p) => [p.label, p.amountUsd])).toEqual([['Site', 10], ['Agent', 4.5]]);
        expect(spend.byApiKey.map((k) => [k.label, k.amountUsd])).toEqual([['Production', 14.5], ['No API key (console, agents)', 0]]);
    });

    it('projects at the pace so far: $14.50 in 11 days of 30, less $5 included', () => {
        expect(spend.period.daysElapsed).toBe(11);
        expect(spend.projectedSpentUsd).toBe(34.55);
    });

    it('writes a CSV with names and escaping', () => {
        const csv = usageCsv([{ ...rows[0], day: '2026-11-22', detail: 'a "quoted", model' }], { projects: { p1: 'Site' }, apiKeys: { k1: 'Production' } });
        const [header, line] = csv.trim().split('\n');
        expect(header).toBe('day,category,meter,detail,endpoint,project,api_key,quantity,unit,events,amount_usd,included_usd');
        expect(line).toBe('2026-11-22,Models,Tokens,"a ""quoted"", model",/v1/chat/completions,Site,Production,1000,tokens,4,10.000000,5.000000');
    });
});

describe('free usage', () => {
    it('lists what cost nothing: own-key calls and agent runs, not paid lines', async () => {
        const { freeUsage } = await import('@/lib/billing/period-spend-view');
        const spend = buildPeriodSpend({ state, rows, includedAllowanceUsd: 5, planUsd: 20, now: new Date('2026-12-01T23:00:00Z') });
        expect(freeUsage(spend.categories)).toEqual([
            { label: 'Tokens', detail: 'claude · your key', quantity: 500, unit: 'tokens' },
            { label: 'Agent runs', detail: null, quantity: 7, unit: 'runs' },
        ]);
    });
});
