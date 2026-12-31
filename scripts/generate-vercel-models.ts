/**
 * Writes lib/providers/vercel-models.generated.ts and its model_pricing rows from Vercel AI Gateway's
 * public list: every model Vercel serves that Cencori didn't already offer.
 *
 *   npx tsx scripts/generate-vercel-models.ts database/brimble/<number>_vercel_models.sql
 *
 * Applied SQL files are never edited: give each run a new file name. Models already in config.ts are
 * left alone, whoever serves them. Needs no key.
 */
import { writeFileSync } from 'node:fs';
import { CURATED_PROVIDERS } from '../lib/providers/config';
import { curatedVercelRoutes } from '../lib/providers/vercel-routes';
import type { VercelModel, VercelModelKind } from '../lib/providers/vercel-models';

const BASE = 'https://ai-gateway.vercel.sh/v1';
const KINDS: Record<string, VercelModelKind> = {
    language: 'chat', embedding: 'embedding', reranking: 'reranking', image: 'image', evaluation: 'judgment',
    speech: 'speech', transcription: 'transcription',
};
/** Vercel's vendor name, where Cencori already has another. */
const PROVIDER: Record<string, string> = { alibaba: 'qwen', spacexai: 'xai', moonshotai: 'moonshot', 'typesafe-ai': 'typesafe' };

/** Ids that would clash with another vendor's. */
const RENAME: Record<string, string> = { 'assemblyai/tts-1': 'assemblyai-tts-1', 'assemblyai/tts-1.1': 'assemblyai-tts-1.1' };

const SKIP: Record<string, string> = {
    'vercel/auto': 'a router with no price of its own',
    'openai/gpt-4.1-nano': 'retired by OpenAI; Cencori sends it to gpt-5-nano',
    'mistral/mistral-large-4': 'offered as mistral-large-4-0',
    'openai/gpt-5.1-thinking': 'offered as gpt-5.1',
    'openai/text-embedding-3-large': 'offered by the embeddings endpoint',
    'openai/text-embedding-3-small': 'offered by the embeddings endpoint',
    'openai/text-embedding-ada-002': 'offered by the embeddings endpoint',
    'openai/tts-1': 'offered by the speech endpoint',
    'openai/tts-1-hd': 'offered by the speech endpoint',
    'openai/whisper-1': 'offered by the transcription endpoint',
    'deepgram/nova-3': 'offered by the transcription endpoint',
    'elevenlabs/scribe-v2': 'offered as scribe_v2',
    'elevenlabs/scribe-v3': 'offered as scribe_v3',
    'elevenlabs/eleven-flash-v2.5': 'offered as eleven_flash_v2_5',
    'elevenlabs/eleven-multilingual-v2': 'offered as eleven_multilingual_v2',
    'typesafe-ai/jev': 'an alias of a listed version',
    'deepseek/deepseek-v4-flash': 'the id already answers with V4.1 Flash',
    'deepseek/deepseek-v4-flash-vision-exp': 'the id already goes to B.AI',
    'bfl/flux-pro-1.0-fill': 'only edits an image it is given',
    'langchain/raven-1': 'reads only chat transcripts, which the Judgment API does not send',
    'parallel/parallel-decisions-fast': 'refuses ordinary questions (422, checked 2026-12-31)',
    'inclusionai/ling-3.0-flash': 'answers 404 (checked 2026-12-31)',
    'inclusionai/ling-3.0-flash-fin': 'answers 404 (checked 2026-12-31)',
    'inclusionai/ling-3.0-flash-sante': 'answers 404 (checked 2026-12-31)',
    'inclusionai/ling-3.0-flash-vl': 'answers 404 (checked 2026-12-31)',
    'meta/llama-4-maverick': 'its host refuses this account on where it is (checked 2026-12-31)',
    'stealth/glyph-cluster': 'needs a paid Vercel plan, and keeps what it is sent',
    'sakana/fugu-max': 'answered 503 every time (checked 2026-12-31)',
    'sakana/fugu-ultra': 'answered 503 every time (checked 2026-12-31)',
    'sakana/fugu-ultra-v2': 'answered 503 every time (checked 2026-12-31)',
    'sakana/namazu': 'answered 503 every time (checked 2026-12-31)',
    'scaledown/scaledown-extract-1': 'answered 503 when used as intended (checked 2026-12-31)',
    'scaledown/scaledown-summarize-1': 'answered 503 every time (checked 2026-12-31)',
    'scaledown/toolcall': 'answered 503 when used as intended (checked 2026-12-31)',
    'scaledown/scaledown-classify-1': 'answered 503 every time (checked 2026-12-31)',
    'topaz/wonder-3.5': 'only enlarges an image it is given',
};

/** Where the short version of Vercel's text would drop what matters. */
const DESCRIPTIONS: Record<string, string> = {
    'reflection/beam-contributor': 'Beam 1.0 for coding and agents, free because Reflection may use what you send to train its models. Not for private data.',
    'fish-audio/s2.1-pro': "Fish Audio's S2.1 Pro text-to-speech model.",
};

/** What one image or search cost when tried on 2026-12-31, where Vercel's list has no price. */
const MEASURED: Record<string, number> = {
    'bfl/flux-2-flex': 0.05, 'bfl/flux-2-klein-4b': 0.014, 'bfl/flux-2-klein-9b': 0.015, 'bfl/flux-2-max': 0.07, 'bfl/flux-2-pro': 0.03,
    'google/gemini-2.5-flash-image': 0.039, 'google/gemini-3.1-flash-lite-image': 0.034, 'google/gemini-nano-banana-2.1': 0.039, 'google/gemini-nano-banana-3': 0.038,
    'microsoft/mai-image-2.6': 0.039, 'microsoft/mai-image-2.6-flash': 0.019, 'microsoft/mai-image-2.7': 0.035, 'microsoft/mai-image-2.7-flash': 0.01,
    'minimax/minimax-h3-image': 0.02, 'minimax/minimax-h3-image-highspeed': 0.036,
    'openai/gpt-image-2.5-flare': 0.013, 'openai/gpt-image-2.5-sunburst': 0.013, 'openai/gpt-image-2.6-flare': 0.044, 'openai/gpt-image-2.6-sunburst': 0.044,
    'cohere/rerank-v3.5': 0.002, 'cohere/rerank-v4-fast': 0.002, 'cohere/rerank-v4-pro': 0.0025,
};

interface Tier { cost: string; min?: number; max?: number }
interface Listed {
    id: string; type: string; name: string; description?: string; owned_by: string; released?: number; created?: number;
    context_window?: number; tags?: string[]; modalities?: { input?: string[]; output?: string[] };
    pricing?: Record<string, unknown> & { varies_by_provider?: boolean };
}
interface Host { provider_name: string; pricing: { prompt: string; completion: string; input_cache_read?: string } }

async function get<T>(url: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
        if (response?.ok) return await response.json() as T;
        if (attempt === 4) throw new Error(`${url} answered ${response?.status ?? 'nothing'}`);
        await new Promise((resolve) => setTimeout(resolve, 700 * 2 ** attempt));
    }
}

const million = (perToken: unknown) => Number((Number(perToken) * 1e6).toPrecision(10));
const tiersOf = (pricing: Listed['pricing'], name: string) => pricing?.[`${name}_tiers`] as Tier[] | undefined;

/** The first sentence, short enough for a table. */
function summary(text = ''): string {
    const plain = text.replace(/\s+/g, ' ').trim();
    const sentence = /^.{20,}?[.!?](?=\s|$)/.exec(plain)?.[0] ?? plain;
    return sentence.length <= 160 ? sentence : `${sentence.slice(0, 157).replace(/\s\S*$/, '')}...`;
}

function tokenPrice(model: Listed): NonNullable<VercelModel['tokens']> {
    const p = model.pricing ?? {};
    const tokens: NonNullable<VercelModel['tokens']> = { input: million(p.input ?? 0), output: million(p.output ?? 0) };
    if (p.input_cache_read !== undefined) tokens.cached = million(p.input_cache_read);
    const tiers = tiersOf(p, 'input');
    if (tiers && tiers.length > 1) {
        // One threshold is all a price row has. With three tiers the dearest would overcharge the middle
        // one, so the model's context is cut off where the last tier starts (see contextWindow).
        const at = (name: string, fallback: number) => million(tiersOf(p, name)?.[1]?.cost ?? fallback / 1e6);
        const start = tiers[1]!.min!;
        tokens.long = {
            // "From 200,001" and "from 272,000" both occur; a row's rate starts above its threshold.
            above: start % 1000 === 1 ? start - 1 : start,
            input: at('input', tokens.input),
            output: at('output', tokens.output),
            ...(tokens.cached !== undefined ? { cached: at('input_cache_read', tokens.cached) } : {}),
        };
    }
    return tokens;
}

function contextWindow(model: Listed): number {
    const third = tiersOf(model.pricing, 'input')?.[2]?.min;
    return third ? Math.min(third, model.context_window ?? third) : model.context_window ?? 0;
}

function capabilities(model: Listed): VercelModel['capabilities'] {
    const tags = new Set(model.tags);
    const has: NonNullable<VercelModel['capabilities']> = {
        ...(tags.has('tool-use') ? { tools: true } : {}),
        ...(tags.has('structured-output') ? { structuredOutput: true } : {}),
        ...(tags.has('file-input') ? { fileInput: true } : {}),
        ...(tags.has('video-input') ? { videoInput: true } : {}),
        ...(tags.has('audio-input') ? { audioInput: true } : {}),
        ...(tags.has('implicit-caching') || tags.has('explicit-caching') ? { caching: true } : {}),
    };
    return Object.keys(has).length ? has : undefined;
}

function chatTypes(model: Listed): string[] {
    const types = ['chat'];
    if (model.tags?.includes('reasoning')) types.push('reasoning');
    if (model.tags?.includes('vision') || model.modalities?.input?.includes('image')) types.push('vision');
    if (/cod(e|ex|er|estral)\b|codestral|devstral/.test(model.id)) types.push('code');
    return types;
}

/** Hosts that charge no more than the listed price, when they differ. None: bill the dearest of them. */
function pickHosts(tokens: NonNullable<VercelModel['tokens']>, hosts: Host[]): string[] | undefined {
    const rate = (host: Host) => ({
        input: million(host.pricing.prompt), output: million(host.pricing.completion), cached: million(host.pricing.input_cache_read ?? 0),
    });
    const affordable = hosts.filter((host) => {
        const r = rate(host);
        return r.input <= tokens.input && r.output <= tokens.output && r.cached <= (tokens.cached ?? tokens.input);
    });
    if (affordable.length === hosts.length) return undefined;
    if (affordable.length) return affordable.map((host) => host.provider_name);
    tokens.input = Math.max(...hosts.map((host) => rate(host).input));
    tokens.output = Math.max(...hosts.map((host) => rate(host).output));
    if (tokens.cached !== undefined) tokens.cached = Math.max(...hosts.map((host) => rate(host).cached));
    return undefined;
}

async function build(model: Listed, keepsNothing: Map<string, Set<string>>): Promise<VercelModel> {
    const [vendor, name] = model.id.split('/', 2) as [string, string];
    const provider = PROVIDER[vendor] ?? vendor;
    // QuiverAI's draw SVG, which arrives as text.
    const drawsImages = model.type === 'language' && vendor === 'google' && model.modalities?.output?.includes('image');
    const kind = drawsImages ? 'image' : KINDS[model.type]!;
    const zeroHosts = keepsNothing.get(model.id) ?? new Set<string>();
    const released = model.released ?? model.created;
    const entry: VercelModel = {
        // Anthropic's own ids are hyphenated, and the catalog follows them.
        id: RENAME[model.id] ?? (vendor === 'anthropic' ? name.replaceAll('.', '-') : name),
        vercelId: model.id, provider, kind, name: model.name, description: DESCRIPTIONS[model.id] ?? summary(model.description),
        zeroRetention: zeroHosts.size > 0,
        ...(released ? { addedAt: new Date(released * 1000).toISOString().slice(0, 10) } : {}),
    };
    const p = model.pricing ?? {};
    if (kind === 'chat') {
        entry.types = chatTypes(model);
        entry.contextWindow = contextWindow(model);
        const caps = capabilities(model);
        if (caps) entry.capabilities = caps;
    } else if (model.context_window) {
        entry.contextWindow = model.context_window;
    }
    if (kind === 'reranking' && p.input === undefined) entry.perSearch = MEASURED[model.id];
    else if (['chat', 'embedding', 'reranking', 'judgment'].includes(kind)) entry.tokens = tokenPrice(model);
    if (kind === 'chat') {
        const { data } = await get<{ data: { endpoints: Host[] } }>(`${BASE}/models/${model.id}/endpoints`);
        const hosts = pickHosts(entry.tokens!, data.endpoints);
        if (hosts) {
            entry.hosts = hosts;
            entry.zeroRetention = hosts.some((host) => zeroHosts.has(host));
        }
    }
    if (kind === 'image') entry.perImage = p.image !== undefined ? Number(p.image) : MEASURED[model.id];
    if (kind === 'speech' && p.speech_input_character_cost !== undefined) entry.perCharacter = Number(p.speech_input_character_cost);
    if (kind === 'transcription' && p.transcription_duration_cost_per_second !== undefined) entry.perSecond = Number(p.transcription_duration_cost_per_second);
    return entry;
}

const sql = (value: string) => `'${value.replaceAll("'", "''")}'`;
const perThousand = (perMillion: number) => (perMillion / 1000).toFixed(10).replace(/0+$/, '').replace(/\.$/, '');

function pricingSql(models: VercelModel[], today: string): string {
    const rows = models.filter((model) => model.tokens).map(({ provider, id, tokens, vercelId }) => {
        const t = tokens!;
        const cells = [
            sql(provider), sql(id), perThousand(t.input), perThousand(t.output), t.cached === undefined ? 'null' : perThousand(t.cached),
            ...(t.long ? [String(t.long.above), perThousand(t.long.input), perThousand(t.long.output), t.long.cached === undefined ? 'null' : perThousand(t.long.cached)] : ['null::integer', 'null::numeric', 'null::numeric', 'null::numeric']),
            '0', 'true', sql(`https://ai-gateway.vercel.sh/v1/models/${vercelId}/endpoints`), sql(`${today}T00:00:00Z`), sql(`Via Vercel AI Gateway (${vercelId}).`),
        ];
        return `    (${cells.join(', ')})`;
    });
    const columns = [
        'input_price_per_1k_tokens', 'output_price_per_1k_tokens', 'cached_input_price_per_1k_tokens',
        'long_context_threshold_tokens', 'long_context_input_price_per_1k_tokens', 'long_context_output_price_per_1k_tokens', 'long_context_cached_input_price_per_1k_tokens',
        'cencori_markup_percentage', 'is_active', 'pricing_source_url', 'pricing_reviewed_at', 'review_notes',
    ];
    return [
        `-- Prices for the models Cencori offers through Vercel AI Gateway, at Vercel's list price, ${today}.`,
        '-- Written by scripts/generate-vercel-models.ts. The usage markup is applied in code. Safe to run again.',
        `insert into public.model_pricing\n    (provider, model_name, ${columns.join(', ')})\nvalues`,
        rows.join(',\n'),
        `on conflict (provider, model_name) do update set\n${columns.map((c) => `    ${c} = excluded.${c}`).join(',\n')},\n    updated_at = now();`,
        '',
    ].join('\n');
}

async function main() {
    const sqlFile = process.argv[2];
    if (!sqlFile) throw new Error('Name the SQL file to write.');
    const [{ data: listed }, { data: zero }] = await Promise.all([
        get<{ data: Listed[] }>(`${BASE}/models`),
        get<{ data: Array<{ model_id: string; provider: string }> }>(`${BASE}/models/endpoints?has_zdr=true`),
    ]);
    const keepsNothing = new Map<string, Set<string>>();
    for (const { model_id, provider } of zero) keepsNothing.set(model_id, (keepsNothing.get(model_id) ?? new Set()).add(provider));

    const routed = new Set(curatedVercelRoutes().map(({ route }) => route.id));
    const offered = new Set(CURATED_PROVIDERS.flatMap((provider) => provider.models.map((model) => model.id)));
    const wanted = listed.filter((model) => {
        const name = model.id.split('/')[1]!;
        return KINDS[model.type] && !model.id.endsWith('-batch') && !SKIP[model.id] && !routed.has(model.id)
            && !offered.has(name) && !offered.has(name.replaceAll('.', '-'))
            // Live-only transcribers take a socket, not a file.
            && !(model.type === 'transcription' && (/realtime|streaming|live|flux-general/.test(model.id)));
    });
    const queue = [...wanted];
    const models: VercelModel[] = [];
    await Promise.all(Array.from({ length: 12 }, async () => {
        for (let next = queue.pop(); next; next = queue.pop()) models.push(await build(next, keepsNothing));
    }));
    models.sort((a, b) => a.kind.localeCompare(b.kind) || a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));

    const seen = new Map<string, string>();
    for (const model of models) {
        const other = seen.get(model.id);
        if (other) throw new Error(`${model.vercelId} and ${other} would share the id ${model.id}`);
        seen.set(model.id, model.vercelId);
    }
    const today = new Date().toISOString().slice(0, 10);
    writeFileSync('lib/providers/vercel-models.generated.ts', [
        `// Written by scripts/generate-vercel-models.ts from Vercel AI Gateway's list on ${today}. Don't edit.`,
        "import type { VercelModel } from './vercel-models';",
        '',
        'export const VERCEL_MODELS: readonly VercelModel[] = [',
        ...models.map((model) => `    ${JSON.stringify(model)},`),
        '];',
        '',
    ].join('\n'));
    writeFileSync(sqlFile, pricingSql(models, today));
    const counts: Record<string, number> = {};
    for (const { kind } of models) counts[kind] = (counts[kind] ?? 0) + 1;
    console.log(models.length, counts);
}

void main();
