/**
 * What Cencori meters, in one list (docs: usage billing design, 2026-12-13).
 *
 * Every usage charge names a meter from this list, so the bill can show each
 * category, each meter inside it with its quantity, and where the usage came
 * from (API endpoint, project, API key, model or app). A new product adds its
 * meters here and appears on the bill; nothing else on the billing page changes.
 *
 * The database keeps the meter id and its category with each charge and in the
 * daily rollups (database/brimble/8500_usage_billing.sql).
 */

export const USAGE_CATEGORIES = [
    'models', 'runtime', 'apps', 'memory', 'web', 'voice', 'vision', 'images', 'videos', 'channels', 'observability', 'hosting', 'other',
] as const;
export type UsageCategory = typeof USAGE_CATEGORIES[number];

export const CATEGORY_LABELS: Record<UsageCategory, string> = {
    models: 'Models',
    runtime: 'Agent runtime',
    apps: 'Tools & apps',
    memory: 'Memory',
    web: 'Web',
    voice: 'Voice',
    vision: 'Vision & documents',
    images: 'Images',
    videos: 'Videos',
    channels: 'Channels',
    observability: 'Observability',
    hosting: 'Hosting',
    other: 'Other',
};

export interface MeterDefinition {
    category: UsageCategory;
    label: string;
    /** The unit its quantity counts, plural: "tokens", "searches". */
    unit: string;
}

export const METERS = {
    'models.tokens': { category: 'models', label: 'Tokens', unit: 'tokens' },
    'models.embeddings': { category: 'models', label: 'Embeddings', unit: 'tokens' },
    'models.reranking': { category: 'models', label: 'Reranking', unit: 'requests' },
    'models.moderation': { category: 'models', label: 'Moderation', unit: 'requests' },
    'runtime.runs': { category: 'runtime', label: 'Agent runs', unit: 'runs' },
    'runtime.delegations': { category: 'runtime', label: 'Subagent delegations', unit: 'delegations' },
    'runtime.tests': { category: 'runtime', label: 'Agent tests', unit: 'tests' },
    'runtime.sessions': { category: 'runtime', label: 'Session turns', unit: 'turns' },
    'apps.tool_calls': { category: 'apps', label: 'Tool calls', unit: 'calls' },
    'memory.writes': { category: 'memory', label: 'Memories stored', unit: 'writes' },
    'memory.searches': { category: 'memory', label: 'Memory searches', unit: 'searches' },
    'memory.rag': { category: 'memory', label: 'RAG queries', unit: 'queries' },
    'web.searches': { category: 'web', label: 'Searches', unit: 'searches' },
    'web.fetches': { category: 'web', label: 'Page fetches', unit: 'pages' },
    'web.crawls': { category: 'web', label: 'Crawls', unit: 'crawls' },
    'web.browse': { category: 'web', label: 'Browser sessions', unit: 'sessions' },
    'web.agent_browser': { category: 'web', label: 'Agent browser', unit: 'minutes' },
    'web.proxy_data': { category: 'web', label: 'Browser proxy data', unit: 'MB' },
    'voice.tts': { category: 'voice', label: 'Text to speech', unit: 'requests' },
    'voice.stt': { category: 'voice', label: 'Transcription', unit: 'requests' },
    'voice.realtime': { category: 'voice', label: 'Realtime voice', unit: 'sessions' },
    'vision.images': { category: 'vision', label: 'Image analysis', unit: 'images' },
    'vision.documents': { category: 'vision', label: 'Documents', unit: 'documents' },
    'images.generations': { category: 'images', label: 'Image generation', unit: 'requests' },
    'videos.generations': { category: 'videos', label: 'Video generation', unit: 'videos' },
    'channels.whatsapp': { category: 'channels', label: 'WhatsApp', unit: 'messages' },
    'observability.traces': { category: 'observability', label: 'Traces', unit: 'spans' },
    'hosting.cpu': { category: 'hosting', label: 'CPU', unit: 'vCPU-hours' },
    'hosting.memory': { category: 'hosting', label: 'Memory', unit: 'GB-hours' },
    'hosting.bandwidth': { category: 'hosting', label: 'Bandwidth', unit: 'GB' },
    'other.usage': { category: 'other', label: 'Other usage', unit: 'requests' },
} as const satisfies Record<string, MeterDefinition>;

export type MeterId = keyof typeof METERS;

/** One usage event: the meter and where it came from. Sent with each charge as p_usage. */
export interface UsageRecord {
    meter: MeterId;
    category: UsageCategory;
    /** The model, app or other thing that was used ("gpt-5", "gmail"). */
    detail?: string;
    /** The API endpoint or internal operation that charged ("/v1/chat/completions", "runs.execute"). */
    endpoint?: string;
    project_id?: string;
    api_key_id?: string;
    quantity?: number;
    unit?: string;
}

export function meterDefinition(meter: string): MeterDefinition {
    return (METERS as Record<string, MeterDefinition>)[meter] ?? METERS['other.usage'];
}

export function isMeterId(meter: string): meter is MeterId {
    return meter in METERS;
}

/** A usage record for a meter, with the meter's category and unit filled in. */
export function usageFor(meter: MeterId, extra: Omit<UsageRecord, 'meter' | 'category'> = {}): UsageRecord {
    const def = METERS[meter];
    const record: UsageRecord = { meter, category: def.category, unit: def.unit, quantity: 1, ...extra };
    if (record.quantity !== undefined && !(record.quantity >= 0)) record.quantity = 1;
    return record;
}

function normalize(endpoint: string | null | undefined): string {
    return (endpoint ?? '').toLowerCase().replace(/^\/+/, '').replace(/^api\//, '').replace(/^v1\//, '');
}

/**
 * The meter an API endpoint or internal operation charges. Calls that carry
 * their own detail (a model, an app) pass it on through usageForEndpoint.
 */
export function meterForEndpoint(endpoint: string | null | undefined): MeterId {
    const path = normalize(endpoint);
    if (!path) return 'other.usage';
    if (/^(ai\/)?web\/search/.test(path)) return 'web.searches';
    if (/^(ai\/)?web\/(fetch|extract)/.test(path)) return 'web.fetches';
    if (/^(ai\/)?web\/crawl/.test(path)) return 'web.crawls';
    if (/^(ai\/)?web\/browse/.test(path)) return 'web.browse';
    if (/^(ai\/)?web\//.test(path)) return 'web.fetches';
    if (/^(apps|connectors)\//.test(path)) return 'apps.tool_calls';
    if (/(^|\/)realtime(\/|$)/.test(path)) return 'voice.realtime';
    if (/(^|\/)(speech|tts)(\/|$)/.test(path)) return 'voice.tts';
    if (/(^|\/)(transcriptions?|stt)(\/|$)/.test(path)) return 'voice.stt';
    if (/(^|\/)(audio|voice)(\/|$)/.test(path)) return 'voice.tts';
    if (/(^|\/)documents(\/|$)/.test(path)) return 'vision.documents';
    if (/(^|\/)vision(\/|$)/.test(path)) return 'vision.images';
    if (/(^|\/)images\//.test(path)) return 'images.generations';
    if (/(^|\/)videos(\/|$)/.test(path)) return 'videos.generations';
    if (/(^|\/)rag(\/|$)/.test(path)) return 'memory.rag';
    if (/(^|\/)memory\/(search|recall)/.test(path)) return 'memory.searches';
    if (/(^|\/)(memory|knowledge-bases)(\/|$)/.test(path)) return 'memory.writes';
    if (/(^|\/)embeddings(\/|$)/.test(path)) return 'models.embeddings';
    if (/(^|\/)rerank(\/|$)/.test(path)) return 'models.reranking';
    if (/(^|\/)moderation(\/|$)/.test(path)) return 'models.moderation';
    if (/^channels\/whatsapp|whatsapp/.test(path)) return 'channels.whatsapp';
    if (/^traces/.test(path)) return 'observability.traces';
    if (/^(ai\/)?(chat|completions|responses|messages)(\/|$)/.test(path)
        || /^(sessions|agents|judgments|agent)\b/.test(path)
        || /^(runs|agents)[./]/.test(path)
        || path === 'tensor') return 'models.tokens';
    return 'other.usage';
}

/** Internal operations whose model usage goes on Models, named for what ran it. */
const OPERATION_DETAILS: Record<string, string> = {
    'runs.execute': 'Agent runs',
    'runs.delegate': 'Subagents',
    'agents.studio_test': 'Agent tests',
    'agents.version_test': 'Agent tests',
    tensor: 'Tensor',
};

/** The usage record for a charge known only by its endpoint (and maybe its model or app). */
export function usageForEndpoint(endpoint: string | null | undefined, extra: Omit<UsageRecord, 'meter' | 'category'> = {}): UsageRecord {
    const meter = meterForEndpoint(endpoint);
    const path = normalize(endpoint);
    // An app's tool call names the app in its operation ("apps/gmail").
    const app = meter === 'apps.tool_calls' ? path.split('/')[1] : undefined;
    const operation = OPERATION_DETAILS[path];
    const detail = app ?? operation;
    return usageFor(meter, { endpoint: endpoint ?? undefined, ...(detail ? { detail } : {}), ...extra });
}

/** Older ledger rows name only a service; read them as that category's catch-all. */
export function categoryOf(meterOrService: string | null | undefined): UsageCategory {
    const value = meterOrService ?? '';
    if (isMeterId(value)) return METERS[value].category;
    const head = value.split('.')[0];
    return (USAGE_CATEGORIES as readonly string[]).includes(head) ? (head as UsageCategory) : 'other';
}
