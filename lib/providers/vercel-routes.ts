/**
 * Which catalog models Vercel AI Gateway also serves, and how Cencori uses it for each.
 *
 * Customers never see this: a model keeps its id, its provider name, its price and its logs. Only the
 * account the call runs on changes, and only for calls on Cencori's own keys. A project's own provider
 * key always goes straight to that provider.
 *
 * `first`: Vercel, then Cencori's direct key if Vercel can't answer.
 * `backup`: the direct key, then Vercel.
 *
 * `hosts` limits which companies Vercel may use, in order. Vercel prices the same open model
 * differently by host, and Cencori bills one rate, so a model with dearer hosts names the ones that
 * charge no more than Cencori's row. `zeroRetention` is whether at least one allowed host keeps nothing.
 *
 * Left out on purpose, because Vercel charges more than Cencori's model_pricing row and every call
 * would lose money: gpt-5.6-sol, deepseek-v4-pro, sonar, qwen3.8-27b. Move them when the row changes.
 * Also left out: mistral-large-latest (Vercel has no "latest", and its two versions are priced apart).
 *
 * Checked 2026-12-31 against https://ai-gateway.vercel.sh/v1/models and each model's /endpoints.
 *
 * Client-safe: the catalog page reads it for the ZDR badge.
 */
import { VERCEL_MODELS } from './vercel-models.generated';

export const VERCEL_BASE_URL = 'https://ai-gateway.vercel.sh/v1';

export interface VercelRoute {
    /** The id Vercel knows the model by. */
    id: string;
    use: 'first' | 'backup';
    hosts?: readonly string[];
    zeroRetention: boolean;
}

const first = (id: string, zeroRetention = true, hosts?: readonly string[]): VercelRoute =>
    ({ id, use: 'first', zeroRetention, ...(hosts ? { hosts } : {}) });
const backup = (id: string, zeroRetention = true, hosts?: readonly string[]): VercelRoute =>
    ({ id, use: 'backup', zeroRetention, ...(hosts ? { hosts } : {}) });

const sameName = (vendor: string, models: string[]): Record<string, VercelRoute> =>
    Object.fromEntries(models.map((model) => [model, first(`${vendor}/${model}`)]));

// The hosts that charge DeepSeek's own price. Alibaba is the one that keeps nothing.
const DEEPSEEK_FLASH = first('deepseek/deepseek-v4.1-flash', true, ['deepseek', 'alibaba', 'novita', 'tencent']);
const GLM_HOSTS = ['zai', 'baseten', 'fireworks', 'mistral'] as const;
const KIMI_HOSTS = ['moonshotai', 'baseten', 'fireworks', 'togetherai'] as const;
const QWEN_HOSTS = ['alibaba', 'fireworks'] as const;

const ROUTES: Record<string, Record<string, VercelRoute>> = {
    openai: {
        ...sameName('openai', [
            'gpt-6-astra', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6-terra', 'gpt-5.6-luna',
            'gpt-5.5', 'gpt-5.5-pro', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.4-pro',
            'gpt-5.2-pro', 'gpt-5.2', 'gpt-5', 'gpt-5-mini', 'gpt-5-nano',
            'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o3-mini',
        ]),
        'gpt-5.1': first('openai/gpt-5.1-thinking'),
    },
    anthropic: {
        // Fable is kept for 30 days on every host.
        'claude-fable-5-1': first('anthropic/claude-fable-5.1', false),
        'claude-fable-5': first('anthropic/claude-fable-5', false),
        'claude-opus-5-5': first('anthropic/claude-opus-5.5'),
        'claude-sonnet-5-5': first('anthropic/claude-sonnet-5.5'),
        'claude-haiku-5-5': first('anthropic/claude-haiku-5.5'),
        'claude-opus-5': first('anthropic/claude-opus-5'),
        'claude-sonnet-5': first('anthropic/claude-sonnet-5'),
        'claude-opus-4-8': first('anthropic/claude-opus-4.8'),
        'claude-opus-4-7': first('anthropic/claude-opus-4.7'),
        'claude-sonnet-4-6': first('anthropic/claude-sonnet-4.6'),
        'claude-opus-4-6': first('anthropic/claude-opus-4.6'),
        'claude-opus-4-5': first('anthropic/claude-opus-4.5'),
        'claude-sonnet-4-5': first('anthropic/claude-sonnet-4.5'),
        'claude-haiku-4-5': first('anthropic/claude-haiku-4.5'),
    },
    google: {
        ...sameName('google', [
            'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'gemini-4-hydrogen',
            'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-pro-preview', 'gemini-3.5-flash',
            'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite',
        ]),
        'gemini-3-flash-preview': first('google/gemini-3-flash'),
    },
    xai: sameName('spacexai', ['grok-4.7', 'grok-4.6', 'grok-4.5', 'grok-4.3']),
    mistral: {
        'mistral-large-4-0': first('mistral/mistral-large-4'),
        'mistral-medium-latest': first('mistral/mistral-medium-3.5'),
        'mistral-small-latest': first('mistral/mistral-small'),
        'codestral-latest': first('mistral/codestral'),
        'ministral-3b': first('mistral/ministral-3b'),
        'ministral-8b': first('mistral/ministral-8b'),
    },
    deepseek: {
        'deepseek-v4.1-flash': DEEPSEEK_FLASH,
        // The retired id, which DeepSeek answers with V4.1 Flash and Tensor still sends.
        'deepseek-v4-flash': DEEPSEEK_FLASH,
    },
    // Chosen for the hardware, so only Cerebras itself will do. Vercel doesn't vouch for its retention;
    // Cerebras does, on our own key.
    cerebras: { 'gpt-oss-120b': first('openai/gpt-oss-120b', false, ['cerebras']) },
    // Groq is chosen for speed, and Vercel's Groq costs more than Cencori charges. Others stand in.
    groq: {
        'openai/gpt-oss-120b': backup('openai/gpt-oss-120b', true, ['baseten', 'bedrock']),
        'openai/gpt-oss-20b': backup('openai/gpt-oss-20b', true, ['bedrock', 'parasail']),
    },
    bai: {
        'glm-5.3-flash': backup('zai/glm-5.3-flash', true, GLM_HOSTS),
        'glm-5.4': backup('zai/glm-5.4', true, GLM_HOSTS),
        'glm-5.3': backup('zai/glm-5.3', true, GLM_HOSTS),
        'glm-5.3-flashx': backup('zai/glm-5.3-flashx', false),
        'kimi-k3.1-pro': backup('moonshotai/kimi-k3.1-pro', true, KIMI_HOSTS),
        'kimi-k3.1-pro-highspeed': backup('moonshotai/kimi-k3.1-pro-highspeed', true, ['moonshotai', 'bedrock']),
        'kimi-k3': backup('moonshotai/kimi-k3', true, KIMI_HOSTS),
        'qwen4-max': backup('alibaba/qwen4-max', true, QWEN_HOSTS),
        'qwen3.8-max': backup('alibaba/qwen3.8-max', true, QWEN_HOSTS),
        'qwen3.8-flash': backup('alibaba/qwen3.8-flash', true, QWEN_HOSTS),
    },
};

/** The routes chosen by hand above. */
export function curatedVercelRoutes(): Array<{ provider: string; model: string; route: VercelRoute }> {
    return Object.entries(ROUTES).flatMap(([provider, models]) =>
        Object.entries(models).map(([model, route]) => ({ provider, model, route })));
}

// Models that only Vercel serves for Cencori have no direct key to fall back to, unless their
// provider is one Cencori also holds a key for.
const GENERATED = new Map(VERCEL_MODELS.map((model) =>
    [`${model.provider}:${model.id}`, first(model.vercelId, model.zeroRetention, model.hosts)]));

export function vercelRoute(provider: string, model: string): VercelRoute | null {
    const routes = Object.hasOwn(ROUTES, provider) ? ROUTES[provider]! : null;
    return routes && Object.hasOwn(routes, model) ? routes[model]! : GENERATED.get(`${provider}:${model}`) ?? null;
}

/** Providers with at least one chat model that Vercel serves. */
export const VERCEL_ROUTED_PROVIDERS: readonly string[] = [...new Set([
    ...Object.keys(ROUTES),
    ...VERCEL_MODELS.filter((model) => model.kind === 'chat').map((model) => model.provider),
])];
