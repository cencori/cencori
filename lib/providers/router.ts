/**
 * Provider Router
 * 
 * Routes AI requests to the appropriate provider based on model name
 */

import { AIProvider } from './base';
import { ProviderError } from './errors';
import { vercelModel } from './vercel-models';

const MODEL_ALIASES: Record<string, string> = {
    'gpt-5.4-thinking': 'gpt-5.4',
    'gpt-5.3-instant': 'gpt-5.3-chat-latest',
    'gpt-5.3': 'gpt-5.3-chat-latest',
    // Anthropic's own model IDs are hyphenated (`claude-haiku-4-5`). Our
    // catalog advertised dotted names the API has never accepted, so map them
    // rather than break every project already sending them.
    'claude-haiku-4.5': 'claude-haiku-4-5',
    'claude-sonnet-4.5': 'claude-sonnet-4-5',
    'claude-opus-4.5': 'claude-opus-4-5',
    'claude-sonnet-4.6': 'claude-sonnet-4-6',
    'claude-opus-4.6': 'claude-opus-4-6',
    'claude-opus-4.7': 'claude-opus-4-7',
    'claude-opus-4.8': 'claude-opus-4-8',
    // 5.5 generation dotted forms, same reason as the 4.x rows above.
    'claude-sonnet-5.5': 'claude-sonnet-5-5',
    'claude-haiku-5.5': 'claude-haiku-5-5',
    'claude-opus-5.5': 'claude-opus-5-5',
    'claude-fable-5.2': 'claude-fable-5-2',
    'claude-opus-5.6': 'claude-opus-5-6',
    'claude-sonnet-5.6': 'claude-sonnet-5-6',
    // Mistral Large 4: the versioned `mistral-large-4-0` id is what Mistral's
    // docs and native examples use; accept the bare major-version form too
    // (it is what gateways like Vercel advertise) and send the versioned id
    // upstream. Pricing is keyed on the versioned id.
    'mistral-large-4': 'mistral-large-4-0',
    // Centaur is the public codename; the upstream endpoint only answers to
    // its internal id. Normalization happens before billing and the upstream
    // call, so pricing keys must use the internal id (see free-models.ts).
    'centaur': 'julian-origin',
    // Maximo Atlas 1.2 and 1.3 retired 2026-11-07. Callers still sending them
    // (saved agents, templates, SDK code) go to the nearest successor rather
    // than fail: 1.5 keeps 1.2's image input, 1.4 is 1.3's text-only line.
    // Billed at the successor's price.
    'maximo-atlas-1.2': 'maximo-atlas-1.5',
    'maximo-atlas-1.3': 'maximo-atlas-1.4',
    // OpenAI retired GPT-4.1 Nano (2026-11-10: "model_not_found ... has been
    // deprecated"). Its successor costs the same or less ($0.05/$0.40 vs
    // $0.10/$0.40 per 1M), so callers still sending it keep working.
    'gpt-4.1-nano': 'gpt-5-nano',
};

/**
 * Providers whose model ids are genuinely `vendor/model` upstream, so the part
 * before the slash must be preserved rather than read as a routing prefix.
 */
const NAMESPACED_MODEL_ID_PROVIDERS = new Set(['huggingface', 'groq']);

// Explicit model-to-provider mapping for models whose IDs would route to the wrong provider via prefix matching
const MODEL_PROVIDER_OVERRIDES: Record<string, string> = {
    // Cerebras (gpt-oss- conflicts with gpt- → openai)
    'gpt-oss-120b': 'cerebras',
    'zai-glm-4.7': 'cerebras',
    'gemma-4-31b': 'cerebras',
    // HuggingFace (deepseek- prefix → deepseek, / prefix → wrong org, llama- → groq)
    'deepseek-ai/DeepSeek-V4-Flash': 'huggingface',
    'axiveri/africlaude-7b': 'huggingface',
    'Qwen/Qwen2.5-72B-Instruct': 'huggingface',
    'mistralai/Mistral-Large-3': 'huggingface',
    'meta-llama/Llama-3.3-70B-Instruct': 'huggingface',
    'meta-llama/Llama-4-Maverick': 'huggingface',
    // Groq (conflict with openai/qwen/moonshot prefixes)
    // Verified 2026-09-23: qwen3.6-27b 404s upstream and was removed from the
    // catalog; only the ids below are served.
    'openai/gpt-oss-120b': 'groq',
    'openai/gpt-oss-20b': 'groq',
    'qwen/qwen3-32b': 'groq',
    'qwen/qwen3.8-27b': 'groq',
    'openai/gpt-oss-safeguard-20b': 'groq',
    'moonshotai/kimi-k2-instruct': 'groq',
    'allam-2-7b': 'groq',
    // Vercel AI Gateway legs. The `vercel/` prefix is routing-only: the
    // gateway serves the catalog id, so normalizeModelName strips exactly one
    // leading `vercel/` (sending the full prefixed id upstream 404s — same
    // lesson as Groq's namespaced ids, inverted).
    'vercel/openai/gpt-oss-20b': 'vercel',
    'vercel/openai/gpt-oss-120b': 'vercel',
    // Google Gemma, served on the Gemini API. No `gemini-` prefix to match on,
    // and the bare `gemma-4-31b` above is the (unfunded) Cerebras id — these
    // carry the `-it` suffix Google publishes.
    'gemma-4-31b-it': 'google',
    'gemma-4-26b-a4b-it': 'google',
    // Maximo AI (defaults to openai)
    'maximo-atlas-1.5': 'maximo',
    'maximo-atlas-1.4': 'maximo',
    'maximo-atlas-1.3': 'maximo',
    'maximo-atlas-1.2': 'maximo',
    'maximo-atlas-1.1': 'maximo',
    // Helix (Launchverse) — autonomous engineering agent personas
    'helix-advisor': 'helix',
    // Centaur stealth preview (bare id, no provider prefix to infer from)
    'centaur': 'centaur',
    // Ordina's Soltura conversation model
    'soltura-4': 'ordina',
    // B.AI — public catalog provider since 2026-10-15 (Z.AI rows hidden).
    // These ids would prefix-match the wrong vendor (glm- → zai, deepseek- →
    // deepseek, qwen → qwen), so each needs an explicit override to the `bai`
    // endpoint that actually serves it. See also: catalog entries in
    // config.ts and OPENAI_COMPATIBLE_ENV_VARS in providers-setup.ts.
    // DeepSeek V4.1 Flash (and the legacy `deepseek-v4-flash` id, which DeepSeek
    // serves V4.1 Flash behind) goes to DeepSeek's own API since 2026-10-28:
    // first word ~1 s there against ~2-3 s on B.AI, same price. B.AI is its
    // first fallback (lib/providers/failover.ts). The vision build stays on B.AI.
    'deepseek-v4-flash': 'deepseek',
    'deepseek-v4-flash-vision-exp': 'bai',
    'glm-5.3-flash': 'bai',
    'deepseek-v4.1-flash': 'deepseek',
    'qwen3.8-flash': 'bai',
    'glm-5.4': 'bai',
    'glm-5.3': 'bai',
    'glm-5.3-flashx': 'bai',
    'kimi-k3.1-pro': 'bai',
    'kimi-k3.1-pro-highspeed': 'bai',
    'kimi-k3': 'bai',
    'kimi-k2.8-preview': 'bai',
    'qwen4-max': 'bai',
    'qwen3.8-max': 'bai',
    'qwen3.8-27b': 'bai',
    'seedance-2.6': 'bai',
    'seedance-2.6-flash': 'bai',
    'seedance-2.0-mini': 'bai',
};

/**
 * Provider Router Class
 * Manages provider instances and routes requests to the correct provider
 */
export class ProviderRouter {
    private providers: Map<string, AIProvider> = new Map();

    /**
     * Register a provider instance
     */
    registerProvider(name: string, provider: AIProvider): void {
        this.providers.set(name, provider);
    }

    /**
     * Auto-detect provider from model name
     * Returns the provider identifier
     */
    detectProvider(modelName: string): string {
        // Check explicit model-to-provider overrides first (handles ambiguous prefixes)
        const override = MODEL_PROVIDER_OVERRIDES[modelName];
        if (override) return override;

        // Muken's models with the refusals removed, named after the model they come from.
        if (modelName.endsWith('-abliterated') && !modelName.includes('/')) return 'muken';

        const listed = vercelModel(MODEL_ALIASES[modelName] ?? modelName);
        if (listed) return listed.provider;

        // NOTE: there is deliberately no `:free` suffix rule. OpenRouter (the
        // only provider serving suffixed ids) was removed 2026-09-23, so a
        // `:free` id falls through to the generic `provider/model` split and
        // fails as unconfigured — honest, since nothing serves it.

        // OpenAI models
        if (modelName.startsWith('gpt-') ||
            modelName.startsWith('o1-') ||
            modelName.startsWith('text-') ||
            modelName.startsWith('davinci-')) {
            return 'openai';
        }

        // Anthropic models
        if (modelName.startsWith('claude-')) {
            return 'anthropic';
        }

        // Google models
        if (modelName.startsWith('gemini-') || modelName.startsWith('veo-')) {
            return 'google';
        }

        // Mistral models
        if (modelName.startsWith('mistral-') ||
            modelName.startsWith('codestral-') ||
            modelName.startsWith('open-mistral-') ||
            modelName.startsWith('open-mixtral-')) {
            return 'mistral';
        }

        // Groq models (Llama, Mixtral, Gemma via Groq)
        if (modelName.startsWith('llama-') ||
            modelName.startsWith('llama2-') ||
            modelName.startsWith('llama3-') ||
            modelName.includes('llama') ||
            modelName.startsWith('mixtral-')) {
            return 'groq';
        }

        // Cohere models
        if (modelName.startsWith('command-')) {
            return 'cohere';
        }

        // xAI models
        if (modelName.startsWith('grok-')) {
            return 'xai';
        }

        // Z.AI models
        if (modelName.startsWith('glm-')) {
            return 'zai';
        }

        // DeepSeek models
        if (modelName.startsWith('deepseek-')) {
            return 'deepseek';
        }

        // TypeSafe Jev (Judgment API) — evaluation-only models. They ride
        // POST /v1/judgments, never chat completions; the prefix only tells
        // callers which provider owns the id.
        if (modelName.startsWith('jev-')) {
            return 'typesafe';
        }

        // Cloudflare Clef (Judgment API) — same evaluation-only family. The
        // upstream run endpoint is always @cf/cloudflare/clef; the body's
        // `model` field ('clef'|'clef-flash') selects the size.
        if (modelName.startsWith('clef-')) {
            return 'cloudflare';
        }

        // Muken Grayson (Judgment API) — evaluation-only, like Jev and Clef.
        if (modelName.startsWith('grayson-')) {
            return 'muken';
        }

        // Perplexity models
        if (modelName.includes('sonar')) {
            return 'perplexity';
        }

        // Qwen models (bare ids for the DashScope-compatible endpoint)
        if (modelName.startsWith('qwen-') || modelName.includes('qwen')) {
            return 'qwen';
        }

        // Explicit provider prefix format: "provider/model"
        // e.g., "openai/gpt-4", "anthropic/claude-3-opus"
        if (modelName.includes('/')) {
            const [provider] = modelName.split('/');
            return provider;
        }

        // Custom provider format: "custom-{name}"
        if (modelName.startsWith('custom-')) {
            return modelName;
        }

        throw new ProviderError(
            'router',
            `Cannot determine a provider for model '${modelName}'. Use a known model ID or an explicit provider/model prefix.`,
            undefined,
            false
        );
    }

    /**
     * Get provider instance by name
     */
    getProvider(providerName: string): AIProvider {
        const provider = this.providers.get(providerName);

        if (!provider) {
            throw new ProviderError(
                providerName,
                `Provider '${providerName}' is not registered or not available.`,
                undefined,
                false
            );
        }

        return provider;
    }

    /**
     * Get provider for a specific model
     * Automatically detects the provider from the model name
     */
    getProviderForModel(modelName: string): AIProvider {
        const providerName = this.detectProvider(modelName);
        return this.getProvider(providerName);
    }

    /**
     * Check if a provider is registered
     */
    hasProvider(providerName: string): boolean {
        return this.providers.has(providerName);
    }

    /**
     * Get list of all registered providers
     */
    getAvailableProviders(): string[] {
        return Array.from(this.providers.keys());
    }

    /**
     * Normalize model name
     * If model has a provider prefix and it differs from the detected provider,
     * strip the prefix (routing prefix). If it matches, keep it (namespace).
     * HuggingFace models always keep their full author/model ID.
     */
    normalizeModelName(modelName: string, detectedProvider?: string): string {
        const listed = vercelModel(MODEL_ALIASES[modelName] ?? modelName);
        if (listed && listed.provider === detectedProvider) return listed.id;
        if (modelName.includes('/')) {
            // For these providers the `vendor/` half is part of the id the
            // provider expects upstream, not a routing prefix to strip:
            //
            //  - huggingface: ids are always `author/model`.
            //  - groq:        Groq namespaces the open-weight models it hosts by
            //    their originating lab (`openai/gpt-oss-120b`, `qwen/qwen3.8-27b`,
            //    `moonshotai/kimi-k2-instruct`) and rejects the bare form with
            //    "model does not exist". Only `groq/compound*` survived stripping,
            //    because there the prefix happens to equal the provider name — so
            //    the paid gpt-oss models 404'd upstream while looking correctly
            //    routed. Verified against Groq on 2026-09-10.
            if (NAMESPACED_MODEL_ID_PROVIDERS.has(detectedProvider ?? '')) {
                return MODEL_ALIASES[modelName] || modelName;
            }
            // Vercel AI Gateway: `vercel/` is routing-only; upstream serves the
            // catalog id (`openai/gpt-oss-20b`). Strip exactly one leading
            // segment — the generic rule below would keep the full name because
            // the prefix matches the provider, and that 404s upstream.
            if (detectedProvider === 'vercel' && modelName.startsWith('vercel/')) {
                const stripped = modelName.slice('vercel/'.length);
                return MODEL_ALIASES[stripped] || stripped;
            }
            const [prefix] = modelName.split('/');
            if (detectedProvider && prefix === detectedProvider) {
                // Prefix matches provider — it's a namespace, keep the full name
                return MODEL_ALIASES[modelName] || modelName;
            }
            // Prefix differs — it's a routing prefix, strip it
            const rawModel = modelName.split('/').slice(1).join('/');
            return MODEL_ALIASES[rawModel] || rawModel;
        }
        return MODEL_ALIASES[modelName] || modelName;
    }
}

/**
 * Create a default router instance with lazy-loaded providers
 * Providers are only instantiated when first accessed
 */
export function createDefaultRouter(): ProviderRouter {
    const router = new ProviderRouter();

    // Providers will be registered lazily when needed
    // This avoids loading all provider SDKs upfront

    return router;
}
