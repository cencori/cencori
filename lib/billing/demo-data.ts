/**
 * Sample billing data for previewing the Billing page: open it with ?demo=1
 * outside production. Nothing is read from or written to the database or
 * Bachs; buttons act on this data in the browser only.
 */
import { buildPeriodSpend, type PeriodSpend, type SummaryRow } from '@/lib/billing/period-spend-view';
import { billingPeriod } from '@/lib/billing/period';
import type { SavedCard } from '@/lib/billing/saved-cards';

/** Demo mode is a preview tool: never in production. */
export function isBillingDemo(param: string | null | undefined): boolean {
    return param === '1' && process.env.NODE_ENV !== 'production';
}

// A Pro organization that renews on the 21st, using most of what Cencori offers.
const DEMO_ANCHOR = '2026-10-21T09:00:00Z';
const P = { web: 'proj_demo_web', support: 'proj_demo_support' };
const K = { prod: 'key_demo_prod', staging: 'key_demo_staging' };

const DEMO_ROWS: SummaryRow[] = [
    { meter: 'models.tokens', category: 'models', detail: 'claude-opus-5', endpoint: '/v1/chat/completions', project_id: P.web, api_key_id: K.prod, unit: 'tokens', quantity: 2_140_000, amount_usd: 52.4, included_usd: 5, events: 6120 },
    { meter: 'models.tokens', category: 'models', detail: 'gpt-5.1', endpoint: '/v1/responses', project_id: P.support, api_key_id: K.prod, unit: 'tokens', quantity: 1_380_000, amount_usd: 18.62, included_usd: 0, events: 9480 },
    { meter: 'models.tokens', category: 'models', detail: 'gemini-3-flash · agent runs', endpoint: 'runs.execute', project_id: P.support, unit: 'tokens', quantity: 3_900_000, amount_usd: 9.75, included_usd: 0, events: 1880 },
    { meter: 'models.tokens', category: 'models', detail: 'claude-sonnet-5 · your key', endpoint: '/v1/messages', project_id: P.web, api_key_id: K.staging, unit: 'tokens', quantity: 860_000, amount_usd: 0, included_usd: 0, events: 740 },
    { meter: 'models.embeddings', category: 'models', detail: 'text-embedding-3-small', endpoint: '/v1/embeddings', project_id: P.support, api_key_id: K.prod, unit: 'tokens', quantity: 4_200_000, amount_usd: 3.35, included_usd: 0, events: 2210 },
    { meter: 'runtime.runs', category: 'runtime', detail: 'support-agent', endpoint: 'runs.execute', project_id: P.support, unit: 'runs', quantity: 1880, amount_usd: 0, included_usd: 0, events: 1880 },
    { meter: 'runtime.delegations', category: 'runtime', endpoint: 'runs.delegate', project_id: P.support, unit: 'delegations', quantity: 212, amount_usd: 0, included_usd: 0, events: 212 },
    { meter: 'apps.tool_calls', category: 'apps', detail: 'gmail', endpoint: 'apps/gmail', project_id: P.support, unit: 'calls', quantity: 640, amount_usd: 0.67, included_usd: 0, events: 640 },
    { meter: 'apps.tool_calls', category: 'apps', detail: 'slack', endpoint: 'apps/slack', project_id: P.support, unit: 'calls', quantity: 505, amount_usd: 0.53, included_usd: 0, events: 505 },
    { meter: 'memory.searches', category: 'memory', endpoint: '/v1/memory/search', project_id: P.support, api_key_id: K.prod, unit: 'searches', quantity: 1820, amount_usd: 0.55, included_usd: 0, events: 1820 },
    { meter: 'memory.writes', category: 'memory', endpoint: '/v1/memory/write', project_id: P.support, api_key_id: K.prod, unit: 'writes', quantity: 390, amount_usd: 0.35, included_usd: 0, events: 390 },
    { meter: 'web.searches', category: 'web', endpoint: '/v1/web/search', project_id: P.web, api_key_id: K.prod, unit: 'searches', quantity: 1040, amount_usd: 10.4, included_usd: 0, events: 1040 },
    { meter: 'web.fetches', category: 'web', endpoint: '/v1/web/fetch', project_id: P.web, api_key_id: K.prod, unit: 'pages', quantity: 200, amount_usd: 2.0, included_usd: 0, events: 200 },
    { meter: 'web.agent_browser', category: 'web', detail: 'job-applier', endpoint: 'agents/browser', project_id: P.support, unit: 'minutes', quantity: 1260, amount_usd: 6.3, included_usd: 0, events: 214 },
    { meter: 'web.proxy_data', category: 'web', detail: 'job-applier', endpoint: 'agents/browser', project_id: P.support, unit: 'MB', quantity: 1480, amount_usd: 29.6, included_usd: 0, events: 214 },
    { meter: 'voice.tts', category: 'voice', detail: 'cartesia sonic-2', endpoint: '/api/ai/audio/speech', project_id: P.support, api_key_id: K.prod, unit: 'requests', quantity: 248, amount_usd: 4.95, included_usd: 0, events: 248 },
    { meter: 'voice.stt', category: 'voice', detail: 'whisper-1', endpoint: '/api/ai/audio/transcriptions', project_id: P.support, api_key_id: K.prod, unit: 'requests', quantity: 64, amount_usd: 1.8, included_usd: 0, events: 64 },
    { meter: 'vision.documents', category: 'vision', endpoint: '/api/ai/documents/extract', project_id: P.web, api_key_id: K.prod, unit: 'documents', quantity: 96, amount_usd: 3.1, included_usd: 0, events: 96 },
    { meter: 'channels.whatsapp', category: 'channels', endpoint: 'channels/whatsapp', project_id: P.support, unit: 'messages', quantity: 1310, amount_usd: 1.96, included_usd: 0, events: 1310 },
];

export function demoPeriodSpend(now: Date = new Date()): PeriodSpend {
    const period = billingPeriod(DEMO_ANCHOR, now);
    return buildPeriodSpend({
        state: {
            period_key: period.key,
            starts: period.starts.toISOString(),
            ends: period.ends.toISOString(),
            anchored: true,
            postpaid_enabled: true,
            unbilled_usd: 61.22,
            credit_limit_usd: 250,
        },
        rows: DEMO_ROWS,
        includedAllowanceUsd: 5,
        planUsd: 20,
        projectNames: { [P.web]: 'Marketing site', [P.support]: 'Support agent' },
        apiKeyNames: { [K.prod]: 'Production', [K.staging]: 'Staging' },
        now,
    });
}

export const DEMO_CARDS: SavedCard[] = [
    { id: 'pm_demo_mastercard', brand: 'mastercard', last4: '8680', expMonth: 7, expYear: 2030, currency: 'USD', isDefault: true, expired: false },
    { id: 'pm_demo_verve', brand: 'verve', last4: '4081', expMonth: 3, expYear: 2028, currency: 'NGN', isDefault: false, expired: false },
    { id: 'pm_demo_visa', brand: 'visa', last4: '4242', expMonth: 9, expYear: 2026, currency: 'USD', isDefault: false, expired: true },
];

/** Spend counts what's paid beyond included usage: the demo period's total spent so far. */
export function demoSpendingCap(now: Date = new Date()) {
    return { capUsd: 150, spendUsd: demoPeriodSpend(now).spentUsd, canEdit: true };
}

export const DEMO_INCLUDED = { allowance: 5, remaining: 0 };

/** Billing afterwards on, after a first paid bill. Matches demoPeriodSpend's unbilled amount. */
export const DEMO_POSTPAID = {
    eligible: true,
    reason: null,
    enabled: true,
    paused: false,
    unbilledUsd: 61.22,
    outstandingUsd: 0,
    creditLimitUsd: 250,
    spendingCapUsd: 150,
    canEdit: true,
    optedOut: false,
    autoOnAt: null,
} satisfies import('@/app/(app)/[orgSlug]/~/billing/actions').PostpaidState;
