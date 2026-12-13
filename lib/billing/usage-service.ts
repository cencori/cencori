/**
 * Which service a usage charge was for: one line per service on the monthly
 * bill (docs: usage billing design, 2026-12-13).
 *
 * Charges arrive with a request path (`/api/v1/web/search`) or a short
 * endpoint name (`web/search`, `runs.execute`, `apps/gmail`); both map here.
 */

export const USAGE_SERVICES = ['models', 'web', 'voice', 'vision', 'memory', 'images', 'apps', 'other'] as const;
export type UsageService = typeof USAGE_SERVICES[number];

export const USAGE_SERVICE_LABELS: Record<UsageService, string> = {
    models: 'Models',
    web: 'Web',
    voice: 'Voice',
    vision: 'Vision and documents',
    memory: 'Memory',
    images: 'Images',
    apps: 'Apps',
    other: 'Other',
};

export function usageServiceFor(endpoint: string | null | undefined): UsageService {
    const path = (endpoint ?? '').toLowerCase().replace(/^\/+/, '').replace(/^api\//, '').replace(/^v1\//, '');
    if (!path) return 'other';
    if (/^(ai\/)?web\//.test(path)) return 'web';
    if (/^(apps|connectors)\//.test(path)) return 'apps';
    if (/(^|\/)(audio|speech|transcriptions?|voice|tts|stt|realtime)(\/|$)/.test(path)) return 'voice';
    if (/(^|\/)(vision|documents)(\/|$)/.test(path)) return 'vision';
    if (/(^|\/)images\//.test(path)) return 'images';
    if (/(^|\/)(memory|knowledge-bases|rag)(\/|$)/.test(path)) return 'memory';
    if (/^(ai\/)?(chat|completions|responses|embeddings|moderation)(\/|$)/.test(path)
        || /^(sessions|agents|judgments)\//.test(path)
        || /^(runs|agents)[./]/.test(path)
        || path === 'tensor') return 'models';
    return 'other';
}
