import OpenAI from 'openai';
import { OPENAI_COMPATIBLE_ENDPOINTS } from './openai-compatible';

/**
 * OpenAI embeddings and images.
 *
 * A customer's own key goes straight to OpenAI. Calls on Cencori's account go through Vercel AI
 * Gateway, which serves the same OpenAI models at the same prices and is where Cencori holds
 * credit; without that key they fall back to Cencori's own OpenAI key.
 *
 * Only for models Vercel lists under `openai/`. Moderation and audio are not among them.
 */
export interface OpenAICaller {
    client: OpenAI;
    /** The id to send upstream. Log, bill and answer with the plain model id, never this one. */
    upstreamModel: (model: string) => string;
}

export function openAICaller(customerKey: string | null | undefined, timeout = 55_000): OpenAICaller | null {
    const options = { timeout, maxRetries: 0 };
    if (customerKey) {
        return { client: new OpenAI({ ...options, apiKey: customerKey }), upstreamModel: (model) => model };
    }
    const vercelKey = process.env.AI_GATEWAY_API_KEY?.trim();
    if (vercelKey) {
        return {
            client: new OpenAI({ ...options, apiKey: vercelKey, baseURL: OPENAI_COMPATIBLE_ENDPOINTS.vercel.baseURL }),
            upstreamModel: (model) => `openai/${model}`,
        };
    }
    const openAIKey = process.env.OPENAI_API_KEY?.trim();
    if (!openAIKey) return null;
    return { client: new OpenAI({ ...options, apiKey: openAIKey }), upstreamModel: (model) => model };
}
