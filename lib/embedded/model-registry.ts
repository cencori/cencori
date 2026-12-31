import { offersZeroRetention } from '@/lib/gateway/zero-retention';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { SUPPORTED_PROVIDERS } from '@/lib/providers/config';
import { vercelModel } from '@/lib/providers/vercel-models';
import { publicProviderLabel } from '@/lib/providers/branding';
import { hasStaticPricing } from '@/lib/providers/pricing';
import { modelRetirement } from '@/lib/providers/retirements';
import { resolveApiKeyModelAccess } from '@/lib/gateway/model-access';
import { VIDEO_MODELS } from '@/lib/video/models';
import { getManagedProviderNames, servedByVercel } from '@/lib/gateway/providers-setup';
import { getManagedJudgmentProviderNames } from '@/lib/judgment/registry';
import type { ModelSource, ModelUnavailableReason, UnifiedModelRow } from './types';

type Admin = ReturnType<typeof createAdminClient>;

const UNKNOWN_CREATED = 0;

// Largest synced-model set read per connection per request. Overflow marks
// the catalog partial rather than silently dominating it.
const SYNCED_MODELS_PER_CONNECTION = 2000;

// PostgREST silently caps unbounded selects (default 1000 rows). Every
// source read states its bound and flags truncation instead.
const PROVIDER_KEYS_CAP = 500;
const CONNECTIONS_CAP = 500;
const CUSTOM_PROVIDERS_CAP = 500;
const PRICING_ROWS_CAP = 5000;

function toEpochSeconds(value: unknown): number {
    const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : UNKNOWN_CREATED;
}

export interface RegistryQuery {
    provider?: string | null;
    type?: string | null;
    available?: boolean | null;
    source?: ModelSource | null;
    connectionId?: string | null;
}

interface KeyAccess {
    allowedModels: string[] | null;
    sponsoredModels: string[] | null;
}

/**
 * Shared unified model registry (ADR-002).
 * Single projection over: Cencori-managed catalog + project BYOK/custom models
 * + synced provider_connection_models + pricing + access policy + provider health.
 *
 * Identity: rows are deduplicated by model id (first occurrence wins:
 * managed catalog, then synced connections, then custom) so counts are
 * distinct eligible IDs. Connection-scoped rows keep their identity via
 * `connection_id` and remain addressable with `?connection_id=`.
 * `partial` is true when any source query failed — a 200 with partial:true
 * is not a complete catalog.
 */
export async function buildUnifiedModelRegistry(
    supabase: Admin,
    opts: { projectId?: string | null; keyAccess?: KeyAccess | null; query?: RegistryQuery },
): Promise<{ models: UnifiedModelRow[]; providers: Array<{ id: string; name: string; supports_byok: boolean; connection_status: string; model_count: number }>; partial: boolean }> {
    const projectId = opts.projectId ?? null;
    const keyAccess = opts.keyAccess ?? { allowedModels: null, sponsoredModels: null };
    const q = opts.query ?? {};

    const managedProviders = getManagedProviderNames();
    for (const provider of getManagedJudgmentProviderNames()) managedProviders.add(provider);

    // Project BYOK/custom presence expands usable set.
    const byokProviders = new Set<string>();
    const customCatalog: Array<{ id: string; owned_by: string; name: string; created: number }> = [];
    const syncedByConnection = new Map<string, UnifiedModelRow[]>();
    const connectionProvider = new Map<string, string>();
    let partial = false;

    if (projectId) {
        const { data: providerKeys, error: keysError } = await supabase
            .from('provider_keys')
            .select('provider')
            .eq('project_id', projectId)
            .eq('is_active', true)
            .limit(PROVIDER_KEYS_CAP + 1);
        if (keysError) partial = true;
        else if ((providerKeys ?? []).length > PROVIDER_KEYS_CAP) partial = true;
        for (const row of (providerKeys ?? []).slice(0, PROVIDER_KEYS_CAP)) {
            if (row.provider) {
                managedProviders.add(row.provider);
                byokProviders.add(row.provider);
            }
        }

        // M0 public connections also contribute.
        const { data: connections, error: connectionsError } = await supabase
            .from('provider_connections')
            .select('id, provider, status')
            .eq('project_id', projectId)
            .eq('status', 'active')
            .limit(CONNECTIONS_CAP + 1);
        if (connectionsError) partial = true;
        const connectionRows = (connections ?? []).slice(0, CONNECTIONS_CAP);
        if ((connections ?? []).length > CONNECTIONS_CAP) partial = true;
        for (const c of connectionRows) {
            connectionProvider.set(c.id as string, c.provider as string);
            byokProviders.add(c.provider as string);
            if (q.connectionId && (c.id as string) !== q.connectionId) continue;
            // Bounded source read: an unbounded sync table would silently
            // dominate the registry. Truncation marks the catalog partial.
            const { data: synced, error: syncedError } = await supabase
                .from('provider_connection_models')
                .select('upstream_model_id, display_name, capabilities, context_window, lifecycle_status, availability_status, unavailable_reason, pricing_status, updated_at')
                .eq('provider_connection_id', c.id as string)
                .limit(SYNCED_MODELS_PER_CONNECTION + 1);
            if (syncedError) partial = true;
            const syncedRows = (synced ?? []) as Array<Record<string, unknown>>;
            if (syncedRows.length > SYNCED_MODELS_PER_CONNECTION) partial = true;
            const rows: UnifiedModelRow[] = (syncedRows.slice(0, SYNCED_MODELS_PER_CONNECTION) ?? []).map((m) => {
                const available = (m.availability_status as string) === 'available';
                return {
                    id: m.upstream_model_id as string,
                    object: 'model' as const,
                    created: toEpochSeconds(m.updated_at),
                    owned_by: c.provider as string,
                    name: (m.display_name as string) || (m.upstream_model_id as string),
                    provider: c.provider as string,
                    source: 'byok' as const,
                    connection_id: c.id as string,
                    types: (m.capabilities as string[]) ?? ['chat'],
                    context_window: (m.context_window as number) ?? 0,
                    status: ((m.lifecycle_status as string) ?? 'active') as UnifiedModelRow['status'],
                    available,
                    unavailable_reason: (m.unavailable_reason as ModelUnavailableReason | null) ?? (available ? null : 'provider_unhealthy'),
                    reasoning_supported: ((m.capabilities as string[]) ?? []).includes('reasoning'),
                    byok_supported: true,
                    managed_access: false,
                    pricing_status: ((m.pricing_status as string) ?? 'unknown') as UnifiedModelRow['pricing_status'],
                    pricing: null,
                };
            });
            syncedByConnection.set(c.id as string, rows);
        }

        const { data: projectCustomProviders, error: customError } = await supabase
            .from('custom_providers')
            .select('id, name, created_at, custom_models(model_name, display_name, is_active, created_at)')
            .eq('project_id', projectId)
            .eq('is_active', true)
            .limit(CUSTOM_PROVIDERS_CAP + 1);
        if (customError) partial = true;
        const customRows = (projectCustomProviders ?? []).slice(0, CUSTOM_PROVIDERS_CAP);
        if ((projectCustomProviders ?? []).length > CUSTOM_PROVIDERS_CAP) partial = true;
        if (Array.isArray(customRows)) {
            const seen = new Set<string>();
            for (const provider of customRows) {
                const tag = `custom:${provider.id}`;
                const models = ((provider.custom_models as unknown[]) ?? [])
                    .filter((m) => (m as { model_name?: string; is_active?: boolean })?.model_name && (m as { is_active?: boolean }).is_active !== false)
                    .map((m) => {
                        const mm = m as { model_name: string; display_name: string | null; created_at: string };
                        return { id: mm.model_name, owned_by: tag, name: mm.display_name || mm.model_name, created: toEpochSeconds(mm.created_at) };
                    });
                for (const m of models) {
                    if (!m.id || seen.has(m.id)) continue;
                    seen.add(m.id);
                    customCatalog.push(m);
                }
            }
        }
    }

    const { data: pricingRows, error: pricingError } = await supabase.from('model_pricing').select('*').eq('is_active', true).limit(PRICING_ROWS_CAP + 1);
    if (pricingError) partial = true;
    if ((pricingRows ?? []).length > PRICING_ROWS_CAP) partial = true;
    const activePricing = ((pricingRows ?? []).slice(0, PRICING_ROWS_CAP)).filter(
        (row) =>
            !(row as { pricing_expires_at?: string }).pricing_expires_at ||
            Date.parse((row as { pricing_expires_at: string }).pricing_expires_at) > Date.now() ||
            ((row as { next_input_price_per_1k_tokens?: number }).next_input_price_per_1k_tokens != null &&
                (row as { next_output_price_per_1k_tokens?: number }).next_output_price_per_1k_tokens != null),
    );
    const priced = new Map<string, { created: number; inputPerM: number; outputPerM: number }>();
    for (const row of activePricing) {
        const r = row as { provider: string; model_name: string; created_at: string; input_price_per_1k_tokens: number; output_price_per_1k_tokens: number };
        priced.set(`${r.provider}:${r.model_name}`, {
            created: toEpochSeconds(r.created_at),
            inputPerM: Number(r.input_price_per_1k_tokens ?? 0) * 1000,
            outputPerM: Number(r.output_price_per_1k_tokens ?? 0) * 1000,
        });
    }

    // Images are charged per picture from their own table, by size and quality. Read only from
    // model_pricing, every image model was listed as unpriced and unavailable.
    const { data: imageRows, error: imageError } = await supabase
        .from('gateway_image_pricing').select('provider, model_name').eq('is_active', true).limit(PRICING_ROWS_CAP + 1);
    if (imageError || (imageRows ?? []).length > PRICING_ROWS_CAP) partial = true;
    const pricedPerImage = new Set((imageRows ?? []).map((row) => `${row.provider}:${row.model_name}`));

    const models: UnifiedModelRow[] = [];

    for (const provider of SUPPORTED_PROVIDERS) {
        for (const model of provider.models) {
            const ownedBy = publicProviderLabel(provider.id, model.id);
            const access = resolveApiKeyModelAccess({
                allowedModels: keyAccess?.allowedModels ?? null,
                sponsoredModels: keyAccess?.sponsoredModels ?? null,
                provider: ownedBy,
                model: model.id,
            });
            const listed = vercelModel(model.id);
            // Chat goes to a project's own key when it has one; the rest of Vercel's models never do.
            const onlyOurs = listed !== null && listed.kind !== 'chat';
            const isImage = model.type.includes('image');
            // Vercel's image models are billed what Vercel says each one cost.
            const perImage = isImage && (pricedPerImage.has(`${ownedBy}:${model.id}`) || listed !== null);
            // Priced per second in code (lib/video/models.ts).
            const isVideo = Object.hasOwn(VIDEO_MODELS, model.id);
            const hasPricing = perImage || listed?.perSearch !== undefined || isVideo || priced.has(`${ownedBy}:${model.id}`) || hasStaticPricing(ownedBy, model.id);
            // Google's image models run only on the project's own key (see the images route).
            // Videos run on whichever provider makes them, not on the one they are listed under.
            const managedAvailable = isVideo ? VIDEO_MODELS[model.id]!.providers.some(({ id }) => managedProviders.has(id))
                : isImage && ownedBy === 'google' && !listed ? byokProviders.has('google') : managedProviders.has(ownedBy) || servedByVercel(ownedBy, model.id);
            // A video runs on a project's own key only through B.AI (lib/video/jobs.ts).
            const takesOwnKey = provider.ownKey !== false && !onlyOurs && (!isVideo || ownedBy === 'bai');
            const available = access.allowed && hasPricing && managedAvailable;
            let reason: ModelUnavailableReason | null = null;
            if (!available) {
                if (!access.allowed) reason = 'model_not_allowed';
                else if (!managedAvailable && !byokProviders.has(provider.id) && !byokProviders.has(ownedBy)) reason = 'provider_connection_required';
                else if (!hasPricing) reason = 'pricing_required';
                else reason = 'unsupported';
            }
            const price = priced.get(`${ownedBy}:${model.id}`);
            const types = Array.isArray(model.type) ? model.type : [model.type];
            models.push({
                id: model.id,
                object: 'model',
                created: price?.created ?? UNKNOWN_CREATED,
                owned_by: ownedBy,
                name: model.name,
                provider: provider.id,
                source: takesOwnKey && (byokProviders.has(provider.id) || byokProviders.has(ownedBy)) ? 'byok' : 'cencori',
                connection_id: null,
                types,
                context_window: model.contextWindow,
                status: 'active',
                available,
                unavailable_reason: reason,
                reasoning_supported: types.includes('reasoning'),
                byok_supported: takesOwnKey,
                managed_access: managedAvailable,
                pricing_status: price || perImage || isVideo || listed?.perSearch !== undefined ? 'priced' : hasStaticPricing(ownedBy, model.id) ? 'priced' : 'unpriced',
                pricing: price ? { input_per_million: price.inputPerM, output_per_million: price.outputPerM, currency: 'USD' } : null,
                ...(listed?.perSearch !== undefined ? { pricing_note: 'Billed per search.' } : {}),
                ...(perImage ? { pricing_note: 'Billed per image, by size and quality.' } : {}),
                ...(isVideo ? { pricing_note: 'Billed per video, by length and resolution.' } : {}),
                zero_data_retention: offersZeroRetention(ownedBy, model.id)
                    && !(takesOwnKey && (byokProviders.has(provider.id) || byokProviders.has(ownedBy))),
                retires_at: modelRetirement(model.id)?.date ?? null,
                replaced_by: modelRetirement(model.id)?.replacedBy ?? null,
                description: model.description,
            });
        }
    }

    for (const rows of syncedByConnection.values()) {
        for (const row of rows) {
            const access = resolveApiKeyModelAccess({
                allowedModels: keyAccess?.allowedModels ?? null,
                sponsoredModels: keyAccess?.sponsoredModels ?? null,
                provider: row.provider,
                model: row.id,
            });
            models.push({ ...row, available: row.available && access.allowed, unavailable_reason: access.allowed ? row.unavailable_reason : 'model_not_allowed' });
        }
    }

    for (const m of customCatalog) {
        const access = resolveApiKeyModelAccess({
            allowedModels: keyAccess?.allowedModels ?? null,
            sponsoredModels: keyAccess?.sponsoredModels ?? null,
            provider: m.owned_by,
            model: m.id,
        });
        if (!access.allowed) continue;
        models.push({
            id: m.id,
            object: 'model',
            created: m.created,
            owned_by: m.owned_by,
            name: m.name,
            provider: m.owned_by,
            source: 'custom',
            connection_id: null,
            types: ['chat'],
            context_window: 0,
            status: 'active',
            available: true,
            unavailable_reason: null,
            reasoning_supported: false,
            byok_supported: false,
            managed_access: false,
            pricing_status: 'custom',
            pricing: null,
            description: `Custom provider model`,
        });
    }

    // BYOK-only auto-router (`auto` / `cencori-auto`): task-routed across the
    // project's active BYOK keys, never billed to Cencori credits. Listed
    // here so callers discover it; availability is explicit — without any
    // BYOK key the reason is `provider_connection_required`. Chat tasks
    // classify from the prompt (code / reasoning / fast / vision);
    // embeddings, image generation, and text-to-speech resolve from the
    // endpoint (`embed` / `image` / `speech`).
    {
        const hasAnyByok = byokProviders.size > 0;
        const autoIds = [
            { id: 'auto', name: 'Auto' },
            { id: 'cencori-auto', name: 'Cencori Auto' },
        ];
        for (const auto of autoIds) {
            const access = resolveApiKeyModelAccess({
                allowedModels: keyAccess?.allowedModels ?? null,
                sponsoredModels: keyAccess?.sponsoredModels ?? null,
                provider: 'cencori',
                model: auto.id,
            });
            const available = access.allowed && hasAnyByok;
            models.push({
                id: auto.id,
                object: 'model',
                created: UNKNOWN_CREATED,
                owned_by: 'cencori',
                name: `${auto.name} (BYOK)`,
                provider: 'cencori',
                source: 'byok',
                connection_id: null,
                types: ['chat', 'embeddings', 'images', 'audio'],
                context_window: 200000,
                status: 'active',
                available,
                unavailable_reason: !access.allowed
                    ? 'model_not_allowed'
                    : !hasAnyByok
                        ? 'provider_connection_required'
                        : null,
                reasoning_supported: true,
                byok_supported: true,
                managed_access: false,
                pricing_status: 'unknown',
                pricing: null,
                pricing_note: 'Priced as the model each call is routed to, billed by your provider. The model and cost are in each response and in the steps of an agent run.',
                description:
                    'Auto-routes by task across your BYOK keys: chat (code / reasoning / fast / vision), embeddings, image generation, and text-to-speech. Requires at least one active provider key. Your provider bills the model each call was routed to, at that model\'s price; Cencori adds no charge. The model used is in each response and in a session turn\'s trace.',
            });
        }
    }

    let filtered = models;
    if (q.provider) filtered = filtered.filter((m) => m.owned_by === q.provider || m.provider === q.provider);
    if (q.type) filtered = filtered.filter((m) => m.types.includes(q.type as string));
    if (q.available === true) filtered = filtered.filter((m) => m.available);
    if (q.source) filtered = filtered.filter((m) => m.source === q.source);
    if (q.connectionId) filtered = filtered.filter((m) => m.connection_id === q.connectionId);

    // Distinct model identities: first occurrence wins (managed, then synced,
    // then custom). Connection-scoped rows keep their own identity so they
    // stay addressable via ?connection_id=.
    const seenIds = new Set<string>();
    const distinct = filtered.filter((m) => {
        const key = m.connection_id ? `${m.id}${m.connection_id}` : m.id;
        if (seenIds.has(key)) return false;
        seenIds.add(key);
        return true;
    });

    const byProvider = new Map<string, number>();
    for (const m of distinct) byProvider.set(m.provider, (byProvider.get(m.provider) ?? 0) + 1);
    const providers = SUPPORTED_PROVIDERS.filter((p) => byProvider.has(p.id)).map((p) => ({
        id: p.id,
        name: p.name,
        supports_byok: true,
        connection_status: managedProviders.has(p.id) ? 'configured' : byokProviders.has(p.id) ? 'byok' : 'not_configured',
        model_count: byProvider.get(p.id) ?? 0,
    }));
    if (byProvider.has('cencori')) {
        const hasAnyByok = byokProviders.size > 0;
        providers.push({
            id: 'cencori',
            name: 'Cencori Auto',
            supports_byok: true,
            connection_status: hasAnyByok ? 'byok' : 'not_configured',
            model_count: byProvider.get('cencori') ?? 0,
        });
    }

    return { models: distinct, providers, partial };
}
