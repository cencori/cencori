/**
 * Memory writeback — quota check → redact → embed → insert, plus the
 * post-chat orchestrator handed to waitUntil(). Runs after the response has
 * flushed; every failure here is logged, never raised.
 */

import { chargePlatformUsageLater } from '@/lib/billing/platform-pricing';
import type { GatewayContext } from '@/lib/gateway-middleware';
import { toLoggedMessages, toLoggedText } from '@/lib/gateway/log-payload';
import { logGatewayRequest, incrementUsage } from '@/lib/gateway-middleware';
import type { createAdminClient } from '@/lib/supabaseAdmin';
import { planIncludesMemory, type SubscriptionTier } from '@/lib/entitlements';
import { embedForMemory } from './embeddings';
import { runEntityGraphWriteback, type EntityGraphWritebackResult } from './entity-persist';
import { extractFacts } from './extraction';
import { filterInjectedFacts } from './guards';
import { checkMemoryOpsQuota } from './ops-quota';
import type { MemoryOpsStatus } from './ops-quota';
import { checkMemoryQuota } from './quota';
import { redactFact } from './redact';
import { reconcileFacts, hashContent, type ReconcileCandidate, type ReconcilePlan } from './reconcile';
import { appendSessionMemories } from './session-store';
import {
    MEMORY_CONTENT_MAX_CHARS,
    resolveMemoryModel,
    toMemoryId,
    type ExtractedFact,
    type MemoryDirective,
    type MemorySettings,
    type WrittenMemory,
} from './types';

/** Default reconciliation model when a caller doesn't pass one. */
const DEFAULT_RECONCILE_MODEL = 'gemini-2.5-flash';
/** Nearest active memories fetched per new fact as reconciliation candidates. */
const RECONCILE_CANDIDATES_PER_FACT = 6;

type SupabaseAdmin = ReturnType<typeof createAdminClient>;

export interface WriteMemoriesParams {
    supabase: SupabaseAdmin;
    organizationId: string;
    projectId: string;
    tier: SubscriptionTier;
    scope: 'user' | 'workspace' | 'org';
    scopeKey: string;
    namespace: string | null;
    facts: ExtractedFact[];
    metadata?: Record<string, unknown>;
    expiresAt?: string | null;
    /**
     * Project settings the caller already holds (carries custom monthly ops
     * caps). When omitted, tier defaults apply.
     */
    settings?: MemorySettings;
    /**
     * Run Layer-1 conflict resolution (ADD/UPDATE/DELETE/NOOP) before persisting.
     * Defaults to true. Set false for the eval-harness baseline (blind insert).
     */
    reconcile?: boolean;
    /** Model used for the reconciliation decision (defaults to gemini-2.5-flash). */
    reconcileModel?: string;
    /**
     * Charge each memory actually stored (meter memory.writes,
     * lib/billing/platform-pricing.ts). Left out, nothing is charged: Tensor's
     * own memory and the eval harness pass none.
     */
    billing?: MemoryWriteBilling;
}

export interface MemoryWriteBilling {
    /** The project's customer this was for, billed on when the project charges its customers. */
    endUserId?: string | null;
    /** 'production' or 'test', for the customer's usage. */
    environment?: string | null;
    /** Unique per request, so a retry never charges twice (a request id). */
    reference: string;
    endpoint?: string;
    apiKeyId?: string | null;
}

/** One charge per request for the memories it stored; skipped duplicates and no-ops are free. */
function chargeMemoryWrites(params: WriteMemoriesParams, count: number): void {
    if (!params.billing || !(count > 0)) return;
    chargePlatformUsageLater({
        organizationId: params.organizationId,
        meter: 'memory.writes',
        quantity: count,
        reference: `${params.billing.reference}:memory.writes`,
        endpoint: params.billing.endpoint ?? '/v1/memory/write',
        projectId: params.projectId,
        apiKeyId: params.billing.apiKeyId ?? null,
        endUserId: params.billing.endUserId ?? null,
        environment: params.billing.environment ?? null,
        tier: params.tier,
    });
}

export interface WriteMemoriesResult {
    written: WrittenMemory[];
    quotaExceeded: boolean;
    /** True when the write was dropped by the ops allowance (MON-6), not the stored-count quota. */
    opsExceeded?: boolean;
    /** The denying ops status, for accurate 429 bodies. */
    opsStatus?: MemoryOpsStatus;
    /** Facts dropped by the injection scan (prompt-injection defense) — never persisted. */
    injectionDropped?: number;
    embeddingCostUsd: number;
    embeddingModel?: string;
    embeddingProvider?: 'openai' | 'google';
    /** How reconciliation resolved the batch (absent when reconcile=false). */
    reconciliation?: { added: number; updated: number; superseded: number; noop: number; fellBack: boolean };
}

/**
 * Persist facts as user-scope memories. Redaction runs per fact; blocked
 * facts are dropped. Org/project always come from the caller's authenticated
 * context — never from user input.
 */
export async function writeMemories(params: WriteMemoriesParams): Promise<WriteMemoriesResult> {
    const { supabase, organizationId, projectId, tier, scope, scopeKey, namespace, facts, metadata, expiresAt } = params;

    if (facts.length === 0) {
        return { written: [], quotaExceeded: false, embeddingCostUsd: 0 };
    }

    const quota = await checkMemoryQuota(supabase, projectId, tier);
    if (!quota.allowed) {
        return { written: [], quotaExceeded: true, embeddingCostUsd: 0 };
    }

    // Ops allowance (MON-6): extraction + reconciliation + embeddings all run
    // on shared managed keys. Denial here saves the LLM spend, not just rows.
    const opsStatus = await checkMemoryOpsQuota({ organizationId, projectId }, tier, scopeKey, 'write', params.settings);
    if (!opsStatus.allowed) {
        console.warn(
            `[Memory] Write ops quota exceeded (scope=${opsStatus.scope}) project=${projectId} — dropping write`
        );
        return { written: [], quotaExceeded: false, opsExceeded: true, opsStatus, embeddingCostUsd: 0 };
    }

    // Redact before anything persists; drop blocked facts.
    const redacted: { content: string; importance: number; redactions: number }[] = [];
    for (const fact of facts) {
        const result = await redactFact(supabase, projectId, fact.content);
        if (result.blocked) continue;
        redacted.push({
            content: result.content.slice(0, MEMORY_CONTENT_MAX_CHARS),
            importance: fact.importance,
            redactions: result.redactions,
        });
    }

    if (redacted.length === 0) {
        return { written: [], quotaExceeded: false, embeddingCostUsd: 0 };
    }

    // Injection scan (prompt-injection defense): facts carrying override
    // language never persist — critical for shared workspace/org scopes, where
    // one writer's poison would reach every reader's context.
    const { clean: safe, dropped } = filterInjectedFacts(redacted);
    const injectionDropped = dropped.length;
    if (injectionDropped > 0) {
        console.warn(`[Memory] Dropped ${injectionDropped} injection-carrying facts (project=${projectId})`);
    }
    if (safe.length === 0) {
        return { written: [], quotaExceeded: false, embeddingCostUsd: 0, injectionDropped };
    }

    // Embed the new facts once — reused both to find reconciliation candidates
    // and (for ADDs) as the stored vector.
    const embedding = await embedForMemory(
        supabase,
        projectId,
        organizationId,
        safe.map(f => f.content)
    );
    const embeddingByContent = new Map<string, number[]>();
    safe.forEach((f, i) => embeddingByContent.set(f.content, embedding.embeddings[i]));

    // A paid plan's price covers memory; nothing is charged.
    const planCovered = planIncludesMemory(tier);
    let totalCostUsd = planCovered ? 0 : embedding.cencoriChargeUsd;

    // ── Layer 1: reconcile against existing memories ─────────────────────────
    const reconcileEnabled = params.reconcile !== false;
    let plan: ReconcilePlan;

    if (reconcileEnabled) {
        const candidateMap = new Map<string, ReconcileCandidate>();
        for (let i = 0; i < safe.length; i++) {
            const { data: cands, error: candErr } = await supabase.rpc('match_gateway_memories_for_write', {
                p_org_id: organizationId,
                p_project_id: projectId,
                p_scope: scope,
                p_scope_key: scopeKey,
                p_query_embedding: JSON.stringify(embedding.embeddings[i]),
                p_limit: RECONCILE_CANDIDATES_PER_FACT,
                p_namespace: namespace,
            });
            if (candErr) {
                // Candidate lookup failed → skip reconciliation, insert as-is.
                console.warn('[Memory] Candidate lookup failed, inserting without reconcile:', candErr.message);
                candidateMap.clear();
                break;
            }
            for (const row of (cands ?? []) as Array<{ id: string; content: string; importance: number; content_hash: string | null }>) {
                candidateMap.set(row.id, {
                    id: row.id,
                    content: row.content,
                    importance: Number(row.importance),
                    contentHash: row.content_hash,
                });
            }
        }

        const reconciled = await reconcileFacts({
            supabase,
            projectId,
            organizationId,
            tier,
            model: params.reconcileModel || DEFAULT_RECONCILE_MODEL,
            facts: safe.map(f => ({ content: f.content, importance: f.importance })),
            candidates: [...candidateMap.values()],
        });
        plan = reconciled.plan;
        totalCostUsd += reconciled.costUsd;
    } else {
        plan = {
            adds: safe.map(f => ({ content: f.content, importance: f.importance })),
            updates: [],
            deletes: [],
            noops: 0,
            fellBack: false,
        };
    }

    const redactionByContent = new Map(safe.map(f => [f.content, f.redactions]));
    const written: WrittenMemory[] = [];

    // ── Apply DELETEs (supersede stale/contradicted facts) ───────────────────
    for (const oldId of plan.deletes) {
        const { error: supErr } = await supabase.rpc('supersede_gateway_memory', {
            p_org_id: organizationId,
            p_old_id: oldId,
            p_new_id: null,
        });
        if (supErr) console.warn('[Memory] Supersede failed:', supErr.message);
    }

    // ── Apply UPDATEs as supersede-old + insert-new (Layer 3) ────────────────
    // A refinement/contradiction inserts the new fact as a fresh active row and
    // marks the old one superseded (valid_to=now, superseded_by=new id) rather
    // than mutating in place — so "what was true before" stays queryable, and
    // active count stays flat (one out, one in).
    if (plan.updates.length > 0) {
        const updateEmbedding = await embedForMemory(
            supabase,
            projectId,
            organizationId,
            plan.updates.map(u => u.content)
        );
        if (!planCovered) totalCostUsd += updateEmbedding.cencoriChargeUsd;
        for (let i = 0; i < plan.updates.length; i++) {
            const u = plan.updates[i];
            const content = u.content.slice(0, MEMORY_CONTENT_MAX_CHARS);
            const { data: ins, error: insErr } = await supabase
                .from('gateway_memories')
                .insert({
                    organization_id: organizationId,
                    project_id: projectId,
                    scope,
                    scope_key: scopeKey,
                    namespace,
                    content,
                    content_hash: hashContent(content),
                    embedding: JSON.stringify(updateEmbedding.embeddings[i]),
                    importance: u.importance,
                    metadata: { ...metadata, supersedes: u.id, reconciled: 'update' },
                    expires_at: expiresAt ?? null,
                })
                .select('id, content, importance')
                .single();
            if (insErr || !ins) {
                console.warn('[Memory] Update-insert failed:', insErr?.message);
                continue;
            }
            // Retire the old fact, linking it to its replacement.
            const { error: supErr } = await supabase.rpc('supersede_gateway_memory', {
                p_org_id: organizationId,
                p_old_id: u.id,
                p_new_id: ins.id,
            });
            if (supErr) console.warn('[Memory] Supersede-on-update failed:', supErr.message);
            written.push({ id: toMemoryId(ins.id), content: ins.content, importance: Number(ins.importance) });
        }
    }

    // ── Apply ADDs (insert genuinely new facts) ──────────────────────────────
    if (plan.adds.length > 0) {
        const rows = plan.adds.map(fact => ({
            organization_id: organizationId,
            project_id: projectId,
            scope,
            scope_key: scopeKey,
            namespace,
            content: fact.content,
            content_hash: hashContent(fact.content),
            embedding: JSON.stringify(embeddingByContent.get(fact.content) ?? []),
            importance: fact.importance,
            metadata: {
                ...metadata,
                piiRedactions: redactionByContent.get(fact.content) ?? 0,
                embeddingProvider: embedding.provider,
                embeddingModel: embedding.model,
            },
            expires_at: expiresAt ?? null,
        }));

        const { data, error } = await supabase
            .from('gateway_memories')
            .insert(rows)
            .select('id, content, importance');

        if (error) {
            console.error('[Memory] Insert failed:', error.message);
            chargeMemoryWrites(params, written.length);
            return {
                written,
                quotaExceeded: false,
                embeddingCostUsd: totalCostUsd,
                embeddingModel: embedding.model,
                embeddingProvider: embedding.provider,
                injectionDropped,
                reconciliation: reconcileEnabled
                    ? { added: 0, updated: plan.updates.length, superseded: plan.deletes.length, noop: plan.noops, fellBack: plan.fellBack }
                    : undefined,
            };
        }

        for (const row of data ?? []) {
            written.push({ id: toMemoryId(row.id), content: row.content, importance: Number(row.importance) });
        }
    }

    chargeMemoryWrites(params, written.length);
    return {
        written,
        quotaExceeded: false,
        embeddingCostUsd: totalCostUsd,
        embeddingModel: embedding.model,
        embeddingProvider: embedding.provider,
        injectionDropped,
        reconciliation: reconcileEnabled
            ? {
                added: plan.adds.length,
                updated: plan.updates.length,
                superseded: plan.deletes.length,
                noop: plan.noops,
                fellBack: plan.fellBack,
            }
            : undefined,
    };
}

export interface RememberExchangeResult {
    written: WrittenMemory[];
    extracted: number;
    quotaExceeded: boolean;
    /** True when the exchange was dropped by the ops allowance (MON-6). */
    opsExceeded: boolean;
    /** The denying ops status, for accurate 429 bodies. */
    opsStatus?: MemoryOpsStatus;
    costUsd: number;
    model: string;
    /** Which provider actually ran extraction ('' when none ran). */
    provider: string;
    /** Truncated per-attempt extraction failure causes (for log triage). */
    attemptErrors: string[];
    /** Extraction LLM attempts used (2 when the first attempt was retried). */
    attempts: number;
    /** Facts parsed before the minImportance filter (distinguishes outage from filtering). */
    parsedCount: number;
    /** Entity-graph outcome for the exchange (absent when the graph is off). */
    graph?: EntityGraphWritebackResult;
}

/**
 * Extract facts from a single {user, assistant} exchange and persist them per
 * the directive's scope — the synchronous, result-returning core behind the
 * `POST /v1/memory/remember` endpoint (the SDK's `memory.remember` helper).
 *
 * Unlike runChatMemoryWriteback this returns what it wrote and does NOT log or
 * bill — the caller (which has the request/response lifecycle) does that.
 */
export async function rememberExchange(params: {
    supabase: SupabaseAdmin;
    organizationId: string;
    projectId: string;
    tier: SubscriptionTier;
    directive: MemoryDirective;
    settings: MemorySettings;
    userText: string;
    assistantText: string;
    requestId?: string;
    /** Override Layer-1 reconciliation (default on). The eval harness sets false for its baseline run. */
    reconcile?: boolean;
    /**
     * Override Layer-5 entity-graph writeback (default on, subject to the
     * project setting). The eval harness sets false so a run measures the
     * semantic layers without paying for a second extraction call per turn.
     */
    graph?: boolean;
    /** Charge the memories stored (see WriteMemoriesParams.billing). */
    billing?: MemoryWriteBilling;
}): Promise<RememberExchangeResult> {
    const { supabase, organizationId, projectId, tier, directive, settings, userText, assistantText, requestId } = params;

    // Ops allowance before extraction (MON-6): a capped project must not burn
    // managed extraction calls. Session scope is Redis-only and ungated.
    if (directive.scope !== 'session') {
        const opsStatus = await checkMemoryOpsQuota({ organizationId, projectId }, tier, directive.scopeKey, 'write', settings);
        if (!opsStatus.allowed) {
            console.warn(
                `[Memory] Write ops quota exceeded (scope=${opsStatus.scope}) project=${projectId} — dropping remember`
            );
            return { written: [], extracted: 0, quotaExceeded: false, opsExceeded: true, opsStatus, costUsd: 0, model: resolveMemoryModel(settings.extractionModel), provider: '', attemptErrors: [], attempts: 0, parsedCount: 0 };
        }
    }

    const extraction = await extractFacts({
        supabase,
        projectId,
        organizationId,
        tier,
        settings,
        extractOverride: directive.extract,
        userText,
        assistantText,
        requestId,
    });

    if (extraction.facts.length === 0) {
        return { written: [], extracted: 0, quotaExceeded: false, opsExceeded: false, costUsd: extraction.costUsd, model: extraction.model, provider: extraction.provider, attemptErrors: extraction.attemptErrors, attempts: extraction.attempts, parsedCount: extraction.parsedCount };
    }

    if (directive.scope === 'session') {
        const items: { content: string; importance: number }[] = [];
        for (const fact of extraction.facts) {
            const result = await redactFact(supabase, projectId, fact.content);
            if (result.blocked) continue;
            items.push({ content: result.content, importance: fact.importance });
        }
        const { clean: sessionItems, dropped } = filterInjectedFacts(items);
        if (dropped.length > 0) {
            console.warn(
                `[Memory] Dropped ${dropped.length} injection-carrying session facts (project=${projectId})`
            );
        }
        await appendSessionMemories(
            organizationId,
            projectId,
            directive.scopeKey,
            sessionItems,
            settings.sessionTtlSeconds
        );
        return {
            written: sessionItems.map(i => ({ id: 'mem_session', content: i.content, importance: i.importance })),
            extracted: extraction.facts.length,
            quotaExceeded: false,
            opsExceeded: false,
            costUsd: extraction.costUsd,
            model: extraction.model,
            provider: extraction.provider,
            attemptErrors: extraction.attemptErrors,
            attempts: extraction.attempts,
            parsedCount: extraction.parsedCount,
        };
    }

    const result = await writeMemories({
        supabase,
        organizationId,
        projectId,
        tier,
        scope: directive.scope,
        scopeKey: directive.scopeKey,
        namespace: directive.namespace,
        facts: extraction.facts,
        reconcile: params.reconcile,
        reconcileModel: extraction.model,
        settings,
        billing: params.billing,
        metadata: {
            extractedFrom: 'chat',
            modelUsed: extraction.model,
            sourceRequestId: requestId,
        },
    });

    // Layer 5: entities + relations for the same exchange, linked to the facts
    // just written. Runs after the write (it needs their ids) and never throws.
    const graph = params.graph === false
        ? undefined
        : await runEntityGraphWriteback({
            supabase,
            organizationId,
            projectId,
            tier,
            settings,
            directive,
            userText,
            assistantText,
            written: result.written,
            requestId,
        });

    return {
        written: result.written,
        extracted: extraction.facts.length,
        quotaExceeded: result.quotaExceeded,
        opsExceeded: result.opsExceeded ?? false,
        opsStatus: result.opsStatus,
        costUsd: extraction.costUsd + result.embeddingCostUsd + (graph?.costUsd ?? 0),
        model: extraction.model,
        provider: extraction.provider,
        attemptErrors: extraction.attemptErrors,
        attempts: extraction.attempts,
        parsedCount: extraction.parsedCount,
        graph,
    };
}

/**
 * Post-chat writeback orchestrator — the function handed to waitUntil().
 * Extracts facts from the exchange, then persists per the directive's scope.
 */
export async function runChatMemoryWriteback(params: {
    supabase: SupabaseAdmin;
    gatewayCtx: GatewayContext;
    directive: MemoryDirective;
    settings: MemorySettings;
    userText: string;
    assistantText: string;
}): Promise<void> {
    const { supabase, gatewayCtx, directive, settings, userText, assistantText } = params;
    const tier = gatewayCtx.tier as SubscriptionTier;

    try {
        // Ops allowance first (MON-6): a capped project must not burn managed
        // extraction/reconciliation calls. Session scope is Redis-only, ungated.
        if (directive.scope !== 'session') {
            const writeOps = await checkMemoryOpsQuota({ organizationId: gatewayCtx.organizationId, projectId: gatewayCtx.projectId }, tier, directive.scopeKey, 'write', settings);
            if (!writeOps.allowed) {
                console.warn(
                    `[Memory] Write ops quota exceeded (scope=${writeOps.scope}) project=${gatewayCtx.projectId} request=${gatewayCtx.requestId}`
                );
                await logGatewayRequest(gatewayCtx, {
                    endpoint: 'memory/writeback',
                    model: 'memory-writeback',
                    provider: 'google',
                    status: 'error',
                    errorMessage: 'memory_ops_quota_exceeded',
                    metadata: { scope: directive.scope, stage: 'ops_quota_exceeded', ops_scope: writeOps.scope },
                    requestPayload: {
                        messages: toLoggedMessages([
                            { role: 'user', content: userText },
                            { role: 'assistant', content: assistantText },
                        ]),
                    },
                });
                return;
            }
        }

        const extraction = await extractFacts({
            supabase,
            projectId: gatewayCtx.projectId,
            organizationId: gatewayCtx.organizationId,
            tier,
            settings,
            extractOverride: directive.extract,
            userText,
            assistantText,
            requestId: gatewayCtx.requestId,
        });

        if (extraction.facts.length === 0) {
            return;
        }

        let writtenCount = 0;
        // What actually landed, post-redaction — logged as the writeback's result.
        let writtenFacts: Array<{ content: string }> = [];
        let quotaExceeded = false;
        let opsExceeded = false;
        let embeddingCostUsd = 0;
        let embeddingModel: string | undefined;
        let embeddingProvider: 'openai' | 'google' | undefined;
        let reconciliation: WriteMemoriesResult['reconciliation'];
        let graph: EntityGraphWritebackResult | undefined;

        if (directive.scope === 'session') {
            // Redact, injection-scan, then append to the Redis session list
            // (no embeddings). Session memory injects wholesale into context,
            // so override language is dropped here, not just at recall.
            const items: { content: string; importance: number }[] = [];
            for (const fact of extraction.facts) {
                const result = await redactFact(supabase, gatewayCtx.projectId, fact.content);
                if (result.blocked) continue;
                items.push({ content: result.content, importance: fact.importance });
            }
            const { clean: sessionItems, dropped } = filterInjectedFacts(items);
            if (dropped.length > 0) {
                console.warn(
                    `[Memory] Dropped ${dropped.length} injection-carrying session facts (project=${gatewayCtx.projectId})`
                );
            }
            await appendSessionMemories(
                gatewayCtx.organizationId,
                gatewayCtx.projectId,
                directive.scopeKey,
                sessionItems,
                settings.sessionTtlSeconds
            );
            writtenCount = sessionItems.length;
            writtenFacts = sessionItems;
        } else {
            const result = await writeMemories({
                supabase,
                organizationId: gatewayCtx.organizationId,
                projectId: gatewayCtx.projectId,
                tier,
                scope: directive.scope,
                scopeKey: directive.scopeKey,
                namespace: directive.namespace,
                facts: extraction.facts,
                reconcileModel: extraction.model,
                settings,
                billing: {
                    reference: gatewayCtx.requestId,
                    endpoint: gatewayCtx.route || '/v1/chat/completions',
                    apiKeyId: gatewayCtx.apiKeyId,
                    endUserId: gatewayCtx.billedEndUserId,
                    environment: gatewayCtx.environment,
                },
                metadata: {
                    extractedFrom: 'chat',
                    modelUsed: extraction.model,
                    sourceRequestId: gatewayCtx.requestId,
                },
            });
            writtenCount = result.written.length;
            writtenFacts = result.written;
            quotaExceeded = result.quotaExceeded;
            opsExceeded = result.opsExceeded ?? false;
            embeddingCostUsd = result.embeddingCostUsd;
            embeddingModel = result.embeddingModel;
            embeddingProvider = result.embeddingProvider;
            reconciliation = result.reconciliation;

            if (quotaExceeded) {
                // Response has already been sent — can't 429. Log it instead.
                console.warn(
                    `[Memory] Writeback dropped (quota exceeded) project=${gatewayCtx.projectId} request=${gatewayCtx.requestId}`
                );
            }

            // Layer 5: entities + relations for the same exchange, linked to
            // the facts just written. Never throws; a graph failure costs the
            // walk, not the facts.
            graph = await runEntityGraphWriteback({
                supabase,
                organizationId: gatewayCtx.organizationId,
                projectId: gatewayCtx.projectId,
                tier,
                settings,
                directive,
                userText,
                assistantText,
                written: result.written,
                requestId: gatewayCtx.requestId,
            });
        }

        const totalCost = extraction.costUsd + embeddingCostUsd + (graph?.costUsd ?? 0);
        await logGatewayRequest(gatewayCtx, {
            endpoint: 'memory/writeback',
            model: extraction.model,            // Managed extraction + embeddings run on Google; only BYOK embeddings
            // are OpenAI. Reflect what actually ran, not a hardcoded 'openai'.
            provider: embeddingProvider ?? 'google',
            status: quotaExceeded || opsExceeded ? 'error' : 'success',
            costUsd: totalCost,
            cencoriChargeUsd: totalCost,
            errorMessage: opsExceeded
                ? 'memory_ops_quota_exceeded'
                : quotaExceeded
                    ? 'memory_quota_exceeded'
                    : undefined,
            metadata: {
                extracted: extraction.facts.length,
                parsed: extraction.parsedCount,
                written: writtenCount,
                scope: directive.scope,
                extraction_model: extraction.model,
                extraction_provider: extraction.provider,
                extraction_attempts: extraction.attempts,
                extraction_attempt_errors: extraction.attemptErrors.slice(-2),
                embedding_model: embeddingModel,
                embedding_provider: embeddingProvider,
                ...(reconciliation
                    ? {
                        reconcile_added: reconciliation.added,
                        reconcile_updated: reconciliation.updated,
                        reconcile_superseded: reconciliation.superseded,
                        reconcile_noop: reconciliation.noop,
                        reconcile_fell_back: reconciliation.fellBack,
                    }
                    : {}),
                ...(graph
                    ? {
                        graph_entities_created: graph.entitiesCreated,
                        graph_entities_merged: graph.entitiesMerged,
                        graph_edges_created: graph.edgesCreated,
                        graph_mentions_created: graph.mentionsCreated,
                    }
                    : {}),
            },
            requestPayload: {
                messages: toLoggedMessages([
                    { role: 'user', content: userText },
                    { role: 'assistant', content: assistantText },
                ]),
                model: extraction.model,
                scope: directive.scope,
            },
            // The facts extracted from the exchange, post-redaction.
            responsePayload: {
                content: writtenFacts.map((fact) => `• ${toLoggedText(fact.content)}`).join('\n'),
                written: writtenCount,
                extracted: extraction.facts.length,
            },
        });

        if (totalCost > 0) {
            await incrementUsage(gatewayCtx, totalCost);
        }
    } catch (error) {
        // Post-response: nothing to surface to the caller, everything to log.
        // Without this record a writeback that throws (e.g. the embedding
        // provider rate-limited, extraction failed) would vanish silently — the
        // client sees write_status 'pending' forever and nothing ever lands.
        // Make the failure visible in the request log instead.
        const message = error instanceof Error ? error.message : 'memory writeback failed';
        console.error('[Memory] Writeback failed:', error);
        try {
            await logGatewayRequest(gatewayCtx, {
                endpoint: 'memory/writeback',
                model: 'memory-writeback',
                provider: 'google',
                status: 'error',
                errorMessage: message,
                metadata: { scope: directive.scope, stage: 'writeback_exception' },
                requestPayload: {
                    messages: toLoggedMessages([
                        { role: 'user', content: userText },
                        { role: 'assistant', content: assistantText },
                    ]),
                },
            });
        } catch (logError) {
            // Never let the failure logger become a new unhandled rejection
            // inside waitUntil().
            console.error('[Memory] Failed to log writeback failure:', logError);
        }
    }
}
