import { vercelRoute } from './vercel-routes';

/**
 * Which providers keep nothing a request sends them, on Cencori's own account.
 *
 * The one list behind the badge in the catalog, `zero_data_retention` on GET /v1/models, the warning
 * on a response, and which providers a zero-retention project may fall back to.
 *
 * `always`: the provider says it keeps no prompts or replies, for every customer.
 * `switch`: it keeps them until the account's admin turns retention off.
 * `approval`: the same, but the provider has to agree first.
 *   Both count only once the provider is in ARRANGED: the code can't see the provider's console, and
 *   claiming it early would be untrue.
 * This list is for Cencori's direct keys. A model Vercel can serve from a host that keeps nothing
 * counts too: Vercel is told so on each request, and refuses rather than use another host.
 * A provider not listed has no zero-retention offer we have found, so it is treated as keeping data.
 *
 * Checked 2026-12-31 against each provider's own pages.
 */
type RetentionTerms = 'always' | 'switch' | 'approval';

const PROVIDER_TERMS: Record<string, RetentionTerms> = {
    cerebras: 'always',
    perplexity: 'always',
    // muken.ai/docs/platform/data-retention, read 2027-01-01.
    muken: 'always',
    groq: 'switch',
    xai: 'switch',
    openai: 'approval',
    anthropic: 'approval',
    mistral: 'approval',
    cohere: 'approval',
};

/** Models their provider keeps for 30 days whatever the account's agreement says. */
const ALWAYS_RETAINED = [/^claude-(fable|mythos)-/, /^claude-opus-5-6\b/];

/** Providers where zero retention has been switched on, or agreed, for Cencori's account. Add one the day it is. */
const ARRANGED: ReadonlySet<string> = new Set<string>([]);

/** True when the provider keeps no prompt or reply for this model, on Cencori's direct key. */
export function hasDirectZeroRetention(provider: string, model: string): boolean {
    const name = provider.toLowerCase();
    const terms = PROVIDER_TERMS[name];
    if (!terms) return false;
    const id = model.toLowerCase().split('/').pop() ?? '';
    if (ALWAYS_RETAINED.some((pattern) => pattern.test(id))) return false;
    return terms === 'always' || ARRANGED.has(name);
}

/** True when a call on Cencori's keys can be answered with no prompt or reply kept, by either way. */
export function hasZeroRetention(provider: string, model: string): boolean {
    return hasDirectZeroRetention(provider, model)
        || vercelRoute(provider.toLowerCase(), model)?.zeroRetention === true;
}

/** What the caller is told about a model that keeps data. Said before use and on every response. */
export function retentionWarning(model: string, ownKey = false): string {
    return ownKey
        ? `${model} runs on your own provider key, so your agreement with that provider decides what it keeps. Cencori has not kept this request.`
        : `${model} does not support zero data retention: its provider may keep this request. Cencori has not kept it.`;
}
