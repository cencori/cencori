/**
 * The platform prices on their own, so client components (the pricing page)
 * can read them without pulling in the charging code in ./platform-pricing,
 * which reaches the database. Change a price here.
 */
import type { MeterId } from './meters';

export const PLATFORM_PRICES_START = '2027-01-01T00:00:00Z';

/**
 * Meters that start on their own date instead of PLATFORM_PRICES_START:
 * products launched after the notice went out, priced from launch.
 */
export const PLATFORM_PRICE_STARTS: Partial<Record<keyof typeof PLATFORM_PRICES_USD, string>> = {
    'web.agent_browser': '2026-12-19T00:00:00Z',
    'web.proxy_data': '2026-12-19T00:00:00Z',
};

export const PLATFORM_PRICES_USD = {
    /** Per agent run, scheduled and subagent runs included. Agent tests are free. */
    'runtime.runs': 0.005,
    /** Per subagent delegation: it is a run of its own. */
    'runtime.delegations': 0.005,
    /** Per Sessions API turn. */
    'runtime.sessions': 0.001,
    /** Per call to an outside app (Composio apps, MCP connectors). Built-in tools are free. */
    'apps.tool_calls': 0.001,
    /** Per memory search. */
    'memory.searches': 0.005,
    /** Per knowledge base or RAG query. */
    'memory.rag': 0.005,
    /** Per memory stored. */
    'memory.writes': 0.001,
    /** Per document page read (document extraction and knowledge base uploads). */
    'vision.documents': 0.003,
    /** Per minute of a browser session. */
    'web.browse': 0.002,
    /**
     * Per minute of an agent's own browser (Browse the web): vault sign-ins,
     * captcha solving, residential IPs. $0.30 an hour; Browserbase costs us
     * $0.10–0.12.
     */
    'web.agent_browser': 0.005,
    /** Per MB through the residential proxy ($20 a GB; costs us $10–12). */
    'web.proxy_data': 0.02,
    /** Per WhatsApp message sent or received, on top of Meta's own fee. */
    'channels.whatsapp': 0.002,
    /** Per span over the plan's monthly trace allowance. */
    'observability.traces': 0.00008,
} as const satisfies Partial<Record<MeterId, number>>;
