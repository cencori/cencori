/**
 * The platform prices on their own, so client components (the pricing page)
 * can read them without pulling in the charging code in ./platform-pricing,
 * which reaches the database. Change a price here.
 */
import type { MeterId } from './meters';

export const PLATFORM_PRICES_START = '2027-01-01T00:00:00Z';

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
    /** Per WhatsApp message sent or received, on top of Meta's own fee. */
    'channels.whatsapp': 0.002,
    /** Per span over the plan's monthly trace allowance. */
    'observability.traces': 0.00008,
} as const satisfies Partial<Record<MeterId, number>>;
