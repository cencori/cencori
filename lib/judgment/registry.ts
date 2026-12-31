/**
 * Judgment provider registry.
 *
 * The Judgment API (POST /v1/judgments) is vendor-neutral: any decision
 * model — any `judgment`-type row in the provider catalog — is served by the
 * same endpoint, the same auth, and the same billing. Each vendor behind it
 * gets one adapter here: how to resolve its key, call it, and price it.
 *
 * Adding another decision vendor is three steps, no route changes:
 *   1. catalog rows with `type: ['judgment']` in lib/providers/config.ts,
 *      plus a `<vendor>-` prefix rule in lib/providers/router.ts,
 *   2. an adapter below (key env, evaluate, price),
 *   3. active `<provider>:<model>` model_pricing rows.
 *
 * Three vendors are wired today: TypeSafe (Jev — ./typesafe.ts), Cloudflare
 * (Clef — ./clef.ts) and Muken (Grayson — ./grayson.ts). All share the route's transport, validation shape and
 * error mapping; they differ only in the upstream contract and key format.
 */

import { ProviderRouter } from '@/lib/providers/router';
import {
    CLEF_MANAGED_ACCOUNT_ENV_VAR,
    CLEF_MANAGED_TOKEN_ENV_VAR,
    CLEF_PROVIDER,
    evaluateClefJudgment,
    priceClefJudgment,
    resolveClefKey,
} from './clef';
import { MUKEN_MANAGED_ENV_VAR, MUKEN_PROVIDER, evaluateGraysonJudgment, priceGraysonJudgment } from './grayson';
import {
    DEFAULT_JUDGMENT_MODEL,
    JUDGMENT_PROVIDER,
    TYPESAFE_MANAGED_ENV_VAR,
    evaluateJudgment,
    isJudgmentCatalogModel,
    priceJudgment,
    resolveJudgmentKey,
    type JudgmentRequest,
} from './typesafe';
import { evaluateVercelJudgment } from './vercel';
import { getPricingFromDB } from '@/lib/providers/pricing';
import { vercelModel, vercelModelsOf } from '@/lib/providers/vercel-models';
import { vercelKey } from '@/lib/providers/vercel-routed';
import type { createAdminClient } from '@/lib/supabaseAdmin';

type Admin = ReturnType<typeof createAdminClient>;

export interface JudgmentEvaluation {
    model: string;
    answers: Record<string, unknown>;
    usage: { input_tokens: number; output_tokens: number };
    /** What the vendor says the call cost, when it does. Billed instead of `price`. */
    costUsd?: number;
}

export interface JudgmentAdapter {
    provider: string;
    managedEnvVar: string;
    /** Every env var the managed (Cencori-paid) key needs; all must be set. */
    managedEnvVars: string[];
    evaluate: (
        apiKey: string,
        request: JudgmentRequest,
        opts: { projectId: string; signal?: AbortSignal; timeoutMs?: number },
    ) => Promise<JudgmentEvaluation>;
    price: (model: string, inputTokens: number) => Promise<number>;
    resolveKey: (
        supabase: Admin,
        projectId: string,
        organizationId: string,
    ) => Promise<{ key: string; usesByok: boolean } | null>;
}

const ADAPTERS: Record<string, JudgmentAdapter> = {
    [JUDGMENT_PROVIDER]: {
        provider: JUDGMENT_PROVIDER,
        managedEnvVar: TYPESAFE_MANAGED_ENV_VAR,
        managedEnvVars: [TYPESAFE_MANAGED_ENV_VAR],
        evaluate: evaluateJudgment,
        price: priceJudgment,
        resolveKey: (supabase, projectId, organizationId) =>
            resolveJudgmentKey(supabase, projectId, organizationId, JUDGMENT_PROVIDER, TYPESAFE_MANAGED_ENV_VAR),
    },
    [CLEF_PROVIDER]: {
        provider: CLEF_PROVIDER,
        managedEnvVar: CLEF_MANAGED_TOKEN_ENV_VAR,
        managedEnvVars: [CLEF_MANAGED_ACCOUNT_ENV_VAR, CLEF_MANAGED_TOKEN_ENV_VAR],
        evaluate: evaluateClefJudgment,
        price: priceClefJudgment,
        resolveKey: (supabase, projectId, organizationId) =>
            resolveClefKey(supabase, projectId, organizationId),
    },
    [MUKEN_PROVIDER]: {
        provider: MUKEN_PROVIDER,
        managedEnvVar: MUKEN_MANAGED_ENV_VAR,
        managedEnvVars: [MUKEN_MANAGED_ENV_VAR],
        evaluate: evaluateGraysonJudgment,
        price: priceGraysonJudgment,
        resolveKey: (supabase, projectId, organizationId) =>
            resolveJudgmentKey(supabase, projectId, organizationId, MUKEN_PROVIDER, MUKEN_MANAGED_ENV_VAR),
    },
};

/** Any vendor's model that Vercel serves, always on Cencori's key. */
function vercelJudgmentAdapter(provider: string): JudgmentAdapter {
    return {
        provider,
        managedEnvVar: 'AI_GATEWAY_API_KEY',
        managedEnvVars: ['AI_GATEWAY_API_KEY'],
        evaluate: (_key, request, opts) => evaluateVercelJudgment(request, opts),
        price: async (model, inputTokens) => (Math.max(0, inputTokens) * (await getPricingFromDB(provider, model)).inputPer1KTokens) / 1000,
        resolveKey: async () => {
            const key = vercelKey();
            return key ? { key, usesByok: false } : null;
        },
    };
}

/** By model as well as vendor: some Jev versions are TypeSafe's own API, others only Vercel's. */
export function judgmentAdapterFor(provider: string, model: string): JudgmentAdapter | null {
    return vercelModel(model)?.kind === 'judgment' ? vercelJudgmentAdapter(provider) : getJudgmentAdapter(provider);
}

export function getJudgmentAdapter(provider: string): JudgmentAdapter | null {
    return ADAPTERS[provider.trim().toLowerCase()] ?? null;
}

/**
 * Judgment vendors Cencori can serve on its own key. They are not chat
 * providers, so the gateway's managed-provider set never lists them; the
 * model catalog adds these so /v1/models reports judgment models available.
 */
export function getManagedJudgmentProviderNames(): Set<string> {
    const providers = new Set<string>();
    for (const adapter of Object.values(ADAPTERS)) {
        if (adapter.managedEnvVars.every((name) => process.env[name]?.trim())) providers.add(adapter.provider);
    }
    if (vercelKey()) for (const model of vercelModelsOf('judgment')) providers.add(model.provider);
    return providers;
}

/**
 * Resolve the adapter serving a judgment model id. Fails closed: unknown
 * ids, non-judgment catalog rows, routed-but-unadapted providers, and
 * providers with no key path each get their own error.
 */
export function resolveJudgmentAdapter(model: string): JudgmentAdapter {
    if (!isJudgmentCatalogModel(model)) {
        throw Object.assign(
            new Error(`Unknown judgment model '${model}'.`),
            { code: 'unknown_model', status: 404 },
        );
    }
    const provider = new ProviderRouter().detectProvider(model);
    const adapter = judgmentAdapterFor(provider, model);
    if (!adapter) {
        throw Object.assign(
            new Error(`Judgment model '${model}' routes to '${provider}', which has no judgment adapter yet.`),
            { code: 'provider_unavailable', status: 501 },
        );
    }
    return adapter;
}

export { DEFAULT_JUDGMENT_MODEL };
