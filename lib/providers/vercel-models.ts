import { VERCEL_MODELS } from './vercel-models.generated';

/**
 * Models Cencori offers only because Vercel AI Gateway serves them. Client-safe.
 *
 * The rest of the catalog is curated in config.ts, and says there how each model is reached.
 */
export type VercelModelKind = 'chat' | 'embedding' | 'reranking' | 'image' | 'judgment' | 'speech' | 'transcription';

export interface VercelModel {
    /** Cencori's id for it. */
    id: string;
    vercelId: string;
    provider: string;
    kind: VercelModelKind;
    name: string;
    description: string;
    /** At least one allowed host keeps nothing. */
    zeroRetention: boolean;
    /** The hosts that charge no more than `tokens`, when hosts differ. */
    hosts?: readonly string[];
    addedAt?: string;
    contextWindow?: number;
    types?: string[];
    capabilities?: { tools?: boolean; structuredOutput?: boolean; fileInput?: boolean; videoInput?: boolean; audioInput?: boolean; caching?: boolean };
    /** USD per 1M tokens. `long` applies to a request with more input than `above`. */
    tokens?: { input: number; output: number; cached?: number; long?: { above: number; input: number; output: number; cached?: number } };
    /** USD for one image at the usual size, for show: the bill is what Vercel says it cost. */
    perImage?: number;
    perSearch?: number;
    perCharacter?: number;
    perSecond?: number;
}

const byId = new Map<string, VercelModel>();
for (const model of VERCEL_MODELS) {
    byId.set(model.id, model);
    byId.set(model.vercelId, model);
}

/** By Cencori's id, or Vercel's (`moonshotai/kimi-k2.5`). */
export function vercelModel(id: string): VercelModel | null {
    return byId.get(id) ?? null;
}

export function vercelModelsOf(...kinds: VercelModelKind[]): VercelModel[] {
    return VERCEL_MODELS.filter((model) => kinds.includes(model.kind));
}
