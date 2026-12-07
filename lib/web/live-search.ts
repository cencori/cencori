import 'server-only';
import { checkCustomRateLimit } from '@/lib/rate-limit';
import { searchTinyFish } from './tinyfish';
import type { WebSearchOptions, WebSearchResult } from './types';

/**
 * Live web search, shared by the Web API (/v1/web/search) and the built-in
 * web_search_preview tool. Every project gets its own per-minute allowance,
 * so one busy project can't use up the search provider's limit for everyone.
 */
export const WEB_SEARCHES_PER_MINUTE: Record<string, number> = {
    free: 5,
    pro: 20,
    team: 30,
    enterprise: 60,
};

export function webSearchesPerMinute(tier: string | null | undefined): number {
    return WEB_SEARCHES_PER_MINUTE[(tier || 'free').toLowerCase()] ?? WEB_SEARCHES_PER_MINUTE.free;
}

/** A Tensor user's own allowance: every Tensor user searches under Tensor's one project. */
export const TENSOR_USER_WEB_SEARCHES_PER_MINUTE = WEB_SEARCHES_PER_MINUTE.pro;

/**
 * Takes one search from this minute's allowance: the project's, or for a call Tensor makes for one
 * of its users, that user's. One project carries all of Tensor's users, so a shared allowance would
 * let a handful of them use up search for everyone else.
 */
export async function takeWebSearchSlot(projectId: string, tier: string | null | undefined, tensorUserId?: string | null) {
    if (tensorUserId) {
        const limit = TENSOR_USER_WEB_SEARCHES_PER_MINUTE;
        const result = await checkCustomRateLimit(`web_search:${projectId}:tensor:${tensorUserId}`, limit, 60);
        return { ...result, limit };
    }
    const limit = webSearchesPerMinute(tier);
    const result = await checkCustomRateLimit(`web_search:${projectId}`, limit, 60);
    return { ...result, limit };
}

export async function liveWebSearch(query: string, options: WebSearchOptions = {}): Promise<WebSearchResult[]> {
    return searchTinyFish(query, options);
}
