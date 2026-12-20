/**
 * Agent run execution, shared by POST /v1/agents/:agentId/runs and the run
 * scheduler (lib/embedded/run-schedules.ts). Moved out of the route unchanged.
 */
import { createAdminClient } from '@/lib/supabaseAdmin';
import { withPrefix } from '@/lib/embedded/http';
import { assertExecutionAdmissible, executionVersionInputs, resolveAgentRuntimeConfig } from '@/lib/embedded/agents';
import { registerRunController, unregisterRunController } from '@/lib/embedded/run-abort';
import { appendRunEvent } from '@/lib/embedded/runs';
import { scheduleEmbeddedWebhook } from '@/lib/embedded/dispatch-webhook';
import { guardToolResult } from '@/lib/safety/tool-result-injection';
import { decodeRunRequest } from '@/lib/embedded/run-request';
import { validateJsonSchema } from '@/lib/embedded/json-schema';
import type { UnifiedMessage, ToolCall, TokenUsage } from '@/lib/providers/base';
import type { ResponsesTool } from '@/lib/gateway/v1-responses-execute';

export function serializeRun(row: Record<string, unknown>) {
    return {
        id: withPrefix('run', row.id as string),
        agent_id: row.agent_id,
        agent_version_id: row.agent_version_id ?? null,
        installation_id: row.installation_id ? withPrefix('ins', row.installation_id as string) : null,
        tenant_id: row.tenant_id ? withPrefix('ten', row.tenant_id as string) : null,
        external_user_id: row.external_user_id ?? null,
        session_id: row.session_id ?? null,
        status: row.status,
        input: decodeRunRequest(row.input_ref).input,
        output: row.output_ref ?? null,
        error: row.error ?? null,
        started_at: row.started_at ?? null,
        completed_at: row.completed_at ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

type PreparedRun = {
    organizationId: string;
    tier: import('@/lib/entitlements').SubscriptionTier;
    runtime: { versionId: string | null; version: string | null; config: Record<string, unknown> | null };
    config: { model?: string; instructions?: string; system_prompt?: string; temperature?: number; max_output_tokens?: number; reasoning_effort?: string; provider_connection_id?: string; tools?: unknown; policy?: unknown };
    model: string;
    reasoningEffort?: 'low' | 'medium' | 'high';
    pinnedConnectionId: string | null;
    input: unknown;
    inputText: string;
    responseFormat: ReturnType<typeof decodeRunRequest>['responseFormat'];
    wantsJson: boolean;
    citations: Array<{ chunk_id: string; source_id: string; score: number }>;
    skillsFailed: boolean;
    runSkillsBlock: string | null;
    runSkillIds: string[];
    runManifest: import('@/lib/embedded/manifest').CapabilityManifest;
    runSnapshots: Map<string, import('@/lib/embedded/mcp').McpServerSnapshot>;
    runMcpTools: ResponsesTool[];
    /** The version's own tools (webhook and system), run in the loop below. */
    runAgentTools: { toolset: import('@/lib/embedded/agent-tools').AgentToolset; agentName?: string };
    runConnector: RunnerConnectorContext;
    runNetPolicy: import('@/lib/embedded/net-policy').NetworkPolicy;
    ruleFor: (name: string) => import('@/lib/embedded/approval-policy').ApprovalRule | null;
    /** The caller's own tools (run request or schedule): the run waits for their output. */
    clientTools: import('@/lib/embedded/run-client-tools').ClientTool[];
    clientToolNames: Set<string>;
    systemParts: string[];
    baseMessages: UnifiedMessage[];
    preGatewayMs: number;
};

type ModelCallResult = {
    content: string;
    toolCalls: ToolCall[];
    usage: TokenUsage;
    cost: { providerCostUsd: number; cencoriChargeUsd: number; markupPercentage: number };
    model: string;
    provider: string;
};

/** Per-run connector dispatch context: hosted tools, snapshots, connections, connector configs. */
type RunnerConnectorContext = {
    tools: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> }; needsApproval?: boolean }>;
    snapshots: Map<string, import('@/lib/embedded/connector-ops').ConnectorSnapshot>;
    rows: Map<string, Record<string, unknown>>;
    configs: Map<string, Record<string, unknown>>;
};

type LoopOutcome = {
    content: string;
    model: string;
    provider: string;
    totalPrompt: number;
    totalCompletion: number;
    totalProviderCost: number;
    totalCharge: number;
    totalGatewayMs: number;
    markupPercentage: number;
    executedToolCalls: Array<{ tool: string; status: 'executed' | 'failed'; action_id: string }>;
    /** Set when the run stopped to wait for calls to be answered (lib/embedded/run-pauses.ts). */
    paused?: { messages: UnifiedMessage[]; pending: import('@/lib/embedded/run-pauses').PendingCall[]; iteration: number };
};

/** Every tool the run's model is offered. */
function allRunTools(prep: PreparedRun): unknown[] {
    return [...prep.runMcpTools, ...prep.runConnector.tools, ...prep.runAgentTools.toolset.definitions, ...prep.clientTools];
}

type RunRow = Record<string, unknown> & {
    project_id: string; tenant_id: string | null; agent_id: string;
    agent_version_id: string | null; installation_id: string | null;
    external_user_id: string | null; input_ref: Record<string, unknown>;
    /** The environment of the key that started it; scheduled runs are production. */
    environment?: string | null;
    created_at?: string;
};

const runEnvironment = (run: { environment?: unknown }): 'production' | 'test' => (run.environment === 'test' ? 'test' : 'production');

/**
 * Claim a queued run (single executor wins) and load everything execution
 * needs: pause recheck, provider config, skills, knowledge, MCP grants.
 * Shared by sync/background and streaming execution.
 */
async function prepareRunExecution(args: {
    supabase: ReturnType<typeof createAdminClient>;
    run: RunRow;
    runId: string;
    executorStartedAt: number;
    /** Carrying on after a wait: the messages are kept, so knowledge isn't looked up again. */
    resume?: { citations: PreparedRun['citations'] };
}): Promise<{ prep: PreparedRun }> {
    const { supabase, run, runId, executorStartedAt } = args;
    // Re-verify pause at execution start: admission may long predate it.
    // A paused agent or installation fails loudly instead of running stale.
    await assertExecutionAdmissible(supabase as never, {
        project_id: run.project_id,
        agent_id: run.agent_id,
        installation_id: run.installation_id,
    });
    const [{ data: project }, { data: ins }, { data: agentRow }] = await Promise.all([
        supabase.from('projects').select('id, organization_id, organizations!inner(subscription_tier)').eq('id', run.project_id).maybeSingle(),
        run.installation_id
            ? supabase.from('agent_installations').select('agent_version_id, update_channel').eq('id', run.installation_id).maybeSingle()
            : Promise.resolve({ data: null }),
        supabase.from('agents').select('name').eq('id', run.agent_id).maybeSingle(),
    ]);
    const organizationId = ((project as { organization_id?: string } | null)?.organization_id as string) ?? '';
    if (!organizationId) throw new Error('Run project has no organization');
    const tier = (((project as { organizations?: { subscription_tier?: string } } | null)?.organizations?.subscription_tier as string) ?? 'free') as import('@/lib/entitlements').SubscriptionTier;

    // Resolve the configured agent. The submission-pinned version wins:
    // upgrades between submit and start apply to newly created runs only.
    // Rows without a pin (legacy) fall back to live installation/channel
    // resolution exactly as before.
    const versionInputs = executionVersionInputs(
        { agent_version_id: run.agent_version_id },
        ins as { agent_version_id?: string | null; update_channel?: string | null } | null,
    );
    const runtime = await resolveAgentRuntimeConfig(supabase as never, {
        agentId: run.agent_id,
        installationVersionId: versionInputs.installationVersionId,
        updateChannel: versionInputs.updateChannel,
    });
    const config = (runtime.config ?? {}) as PreparedRun['config'];
    const model = config.model?.trim();
    if (!model) {
        throw new Error('Agent has no model configured');
    }
    // Manifest controls, validated at publish; re-checked defensively
    // here so a hand-edited config can never inject an invalid value.
    const { REASONING_EFFORTS } = await import('@/lib/embedded/manifest');
    const reasoningEffort = (REASONING_EFFORTS as readonly string[]).includes(config.reasoning_effort as string)
        ? (config.reasoning_effort as 'low' | 'medium' | 'high')
        : undefined;
    const pinnedConnectionId = typeof config.provider_connection_id === 'string' && config.provider_connection_id.trim()
        ? config.provider_connection_id.trim()
        : null;
    const instructions = config.instructions ?? config.system_prompt ?? undefined;

    // Knowledge context: embed the input and retrieve per bound KB (fallback: first chunks).
    const citations: Array<{ chunk_id: string; source_id: string; score: number }> = [];
    const contextSnippets: string[] = [];
    const { input, responseFormat, tools: requestTools } = decodeRunRequest(run.input_ref);
    const inputText = JSON.stringify(input);
    // Installed skills are independent of KB retrieval; overlap their DB
    // lookups instead of serially extending pre-model latency. Skills
    // follow the submission-pinned version, not the live installation.
    const skillsPromise = run.installation_id
        ? import('@/lib/embedded/turn-knowledge')
            .then(({ retrieveTurnSkills }) => retrieveTurnSkills(supabase as never, { installationId: run.installation_id, tenantId: run.tenant_id, versionId: run.agent_version_id }))
            .catch(() => ({ block: null, skill_version_ids: [] as string[], failed: true }))
        : Promise.resolve({ block: null, skill_version_ids: [] as string[] });
    if (args.resume) citations.push(...args.resume.citations);
    else {
        // The agent's own knowledge base, then whatever the installation binds.
        const { agentKnowledgeBaseId } = await import('@/lib/embedded/agent-knowledge');
        const [agentKbId, bound] = await Promise.all([
            agentKnowledgeBaseId(supabase as never, run.agent_id),
            run.installation_id
                ? supabase.from('installation_knowledge_bases').select('knowledge_base_id').eq('installation_id', run.installation_id).then(({ data }) => (data ?? []) as Array<{ knowledge_base_id: string }>)
                : Promise.resolve([] as Array<{ knowledge_base_id: string }>),
        ]);
        const bindings = agentKbId && !bound.some((b) => b.knowledge_base_id === agentKbId)
            ? [{ knowledge_base_id: agentKbId }, ...bound]
            : bound;
        // Skip the embedding call entirely when nothing is bound — it is
        // billed work with no retrieval to serve.
        if (bindings.length === 0) {
            // No knowledge bound; citations stay empty.
        } else try {
            const { embedForMemory } = await import('@/lib/memory/embeddings');
            const embedded = await embedForMemory(supabase as never, run.project_id, organizationId, inputText.slice(-2000));
            const vector = `[${embedded.embeddings[0].join(',')}]`;
            for (const b of (bindings ?? []) as Array<{ knowledge_base_id: string }>) {
                const { data: hits } = await supabase.rpc('match_knowledge_chunks', {
                    p_knowledge_base_id: b.knowledge_base_id,
                    p_query_embedding: vector,
                    p_match_count: 3,
                });
                for (const h of (hits ?? []) as Array<{ id: string; source_id: string; content: string; similarity: number }>) {
                    citations.push({ chunk_id: h.id, source_id: h.source_id, score: h.similarity });
                    contextSnippets.push(h.content.slice(0, 500));
                    if (citations.length >= 5) break;
                }
                if (citations.length >= 5) break;
            }
            // One knowledge query per run (meter memory.rag).
            const { chargePlatformUsageLater } = await import('@/lib/billing/platform-pricing');
            chargePlatformUsageLater({
                organizationId,
                meter: 'memory.rag',
                reference: `${runId}:memory.rag`,
                endpoint: 'runs.execute',
                projectId: run.project_id,
                endUserId: run.external_user_id,
                environment: runEnvironment(run),
            });
        } catch {
            // Embedding/RPC unavailable — fall back to recent chunks so the run still carries citations.
            for (const b of (bindings ?? []) as Array<{ knowledge_base_id: string }>) {
                const { data: chunks } = await supabase.from('knowledge_chunks').select('id, source_id, content').eq('knowledge_base_id', b.knowledge_base_id).limit(3);
                for (const c of (chunks ?? []) as Array<{ id: string; source_id: string; content: string }>) {
                    citations.push({ chunk_id: c.id, source_id: c.source_id, score: 1 });
                    contextSnippets.push(c.content.slice(0, 500));
                    if (citations.length >= 5) break;
                }
                if (citations.length >= 5) break;
            }
        }
    }

    const wantsJson = Boolean(responseFormat);

    // Pinned skill procedures for the installed version (tenant-filtered).
    const skills = await skillsPromise;
    const runSkillsBlock = skills.block;
    const runSkillIds = skills.skill_version_ids;
    const skillsFailed = (skills as { failed?: boolean }).failed === true;
    if (skillsFailed) {
        await appendRunEvent(supabase as never, runId, 'skills.unavailable', { run_id: runId, reason: 'skill read failed; turn runs without skill procedures' });
    }

    const systemParts = [
        typeof (agentRow as { name?: unknown } | null)?.name === 'string' && ((agentRow as { name: string }).name.trim())
            ? `Your name is "${(agentRow as { name: string }).name.trim().slice(0, 120)}". Always introduce yourself as ${(agentRow as { name: string }).name.trim().slice(0, 120)} when asked who you are.`
            : null,
        instructions ? `Instructions: ${instructions}` : null,
        contextSnippets.length > 0
            ? `Company knowledge (cite source IDs [src] in your answer):\n${contextSnippets.map((s, i) => `[${i + 1}] ${s}`).join('\n')}`
            : null,
        runSkillsBlock ? runSkillsBlock : null,
        (await import('@/lib/embedded/agent-tools')).agentClock(),
        wantsJson ? `Respond with JSON only, matching this schema: ${JSON.stringify(responseFormat?.json_schema?.schema ?? {})}` : null,
    ].filter(Boolean) as string[];

    // Hosted MCP grants offered to the model (schemas from stored snapshots).
    const { normalizeManifest } = await import('@/lib/embedded/manifest');
    const runManifest = normalizeManifest((runtime.config ?? {}) as Record<string, unknown>);
    const { loadMcpSnapshots } = await import('@/lib/embedded/mcp');
    const runSnapshots: Map<string, import('@/lib/embedded/mcp').McpServerSnapshot> = runManifest.mcp_tools.length > 0
        ? await loadMcpSnapshots(supabase as never, run.project_id, runManifest.mcp_tools.map((m) => m.server_id))
        : new Map();
    const { mcpManifestTools } = await import('@/lib/embedded/turn-tools');
    const runMcpTools = mcpManifestTools(
        runManifest.mcp_tools,
        new Map([...runSnapshots].map(([id, snap]) => [id, snap.tools])),
    );
    // Imported connector ops (manifest connection_tools): snapshots feed the
    // hosted tool schemas; connection rows + connector oauth configs feed
    // dispatch-time credential injection.
    const { loadConnectorSnapshots, connectorManifestTools } = await import('@/lib/embedded/connector-ops');
    const runConnectorSnapshots = runManifest.connection_tools.length > 0
        ? await loadConnectorSnapshots(supabase as never, run.project_id, runManifest.connection_tools.map((t) => t.connection_id))
        : new Map<string, import('@/lib/embedded/connector-ops').ConnectorSnapshot>();
    const runConnectorTools = connectorManifestTools(runManifest.connection_tools, runConnectorSnapshots);
    const runConnectorRows = new Map<string, Record<string, unknown>>();
    const runConnectorConfigs = new Map<string, Record<string, unknown>>();
    if (runConnectorSnapshots.size > 0) {
        const connIds = [...runConnectorSnapshots.values()].map((s) => s.id);
        const { data: connRows } = await supabase.from('tool_connections').select('id, connector_slug, metadata, encrypted_access_ref, encrypted_refresh_ref, expires_at').eq('project_id', run.project_id).in('id', connIds);
        for (const row of (connRows ?? []) as Record<string, unknown>[]) runConnectorRows.set(String(row.id).toLowerCase(), row);
        const slugs = [...new Set([...runConnectorRows.values()].map((r) => (r.connector_slug as string) ?? '').filter(Boolean))];
        if (slugs.length > 0) {
            const { data: connectorRows } = await supabase.from('connectors').select('slug, oauth_config').in('slug', slugs);
            for (const row of (connectorRows ?? []) as Array<{ slug: string; oauth_config?: unknown }>) {
                runConnectorConfigs.set(row.slug, ((row.oauth_config ?? {}) as Record<string, unknown>));
            }
        }
    }
    const { agentToolset } = await import('@/lib/embedded/agent-tools');
    const runAgentTools = {
        toolset: agentToolset((runtime.config ?? {}) as Record<string, unknown>),
        agentName: typeof (agentRow as { name?: unknown } | null)?.name === 'string' ? (agentRow as { name: string }).name.trim() : undefined,
    };
    const { resolveActionNetworkPolicy } = await import('@/lib/embedded/net-policy');
    const runNetPolicy = await resolveActionNetworkPolicy(supabase as never, { project_id: run.project_id, run_id: runId, approval_policy: {} });
    // The installation's per-tool rules: run without asking, ask first, never.
    const { readApprovalPolicy, ruleForTool } = await import('@/lib/embedded/approval-policy');
    // Without an installation, the agent's own rules (PATCH /v1/agents/:id config.approval_policy) apply.
    const installationPolicy = run.installation_id
        ? readApprovalPolicy(((await supabase.from('agent_installations').select('approval_policy').eq('project_id', run.project_id).eq('id', run.installation_id).maybeSingle()).data as { approval_policy?: unknown } | null)?.approval_policy)
        : readApprovalPolicy(((await supabase.from('agent_configs').select('approval_policy').eq('agent_id', run.agent_id).maybeSingle()).data as { approval_policy?: unknown } | null)?.approval_policy ?? null);
    const ruleFor = (name: string) => ruleForTool(installationPolicy, name);
    // The caller's own tools. A name the agent already has stays the agent's.
    const { readClientTools } = await import('@/lib/embedded/run-client-tools');
    const takenNames = new Set<string>([
        ...[...runMcpTools, ...runConnectorTools, ...runAgentTools.toolset.definitions].map((t) => ((t as { function?: { name?: string }; name?: string }).function?.name ?? (t as { name?: string }).name ?? '')),
    ]);
    const clientTools = readClientTools(requestTools).filter((t) => !takenNames.has(t.function.name));
    const clientToolNames = new Set(clientTools.map((t) => t.function.name));

    const baseMessages: UnifiedMessage[] = [
        ...(systemParts.length > 0 ? [{ role: 'system' as const, content: systemParts.join('\n\n') }] : []),
        { role: 'user' as const, content: inputText },
    ];
    return {
        prep: {
            organizationId, tier, runtime: { versionId: runtime.versionId, version: runtime.version, config: runtime.config as Record<string, unknown> | null },
            config, model, reasoningEffort, pinnedConnectionId,
            input, inputText, responseFormat, wantsJson,
            citations, skillsFailed: (skills as { failed?: boolean }).failed === true, runSkillsBlock, runSkillIds,
            runManifest, runSnapshots, runMcpTools, runAgentTools, runNetPolicy, ruleFor, clientTools, clientToolNames,
            runConnector: { tools: runConnectorTools, snapshots: runConnectorSnapshots, rows: runConnectorRows, configs: runConnectorConfigs },
            systemParts, baseMessages,
            preGatewayMs: Date.now() - executorStartedAt,
        },
    };
}

type LoopContext = {
    supabase: ReturnType<typeof createAdminClient>;
    run: RunRow;
    runId: string;
    baseMessages: UnifiedMessage[];
    runMcpTools: ResponsesTool[];
    runAgentTools: PreparedRun['runAgentTools'];
    runSnapshots: Map<string, import('@/lib/embedded/mcp').McpServerSnapshot>;
    runConnector: RunnerConnectorContext;
    runNetPolicy: import('@/lib/embedded/net-policy').NetworkPolicy;
    ruleFor: (name: string) => import('@/lib/embedded/approval-policy').ApprovalRule | null;
    organizationId: string;
    abortController: AbortController;
    throwIfCancelled: () => Promise<void>;
    clientToolNames: Set<string>;
    /** Carrying on after a wait: the round to count from and the calls already made. */
    startIteration?: number;
    priorToolCalls?: Array<{ tool: string; status: 'executed' | 'failed'; action_id: string }>;
};

type LoopHooks = {
    onDelta?: (text: string) => void;
    onToolCompleted?: (info: { tool: string; status: 'executed' | 'failed'; action_id: string }) => void;
};

const MAX_TOOL_ITERATIONS = 5;

/**
 * Shared hosted-MCP tool loop: model calls → execute read-classified calls
 * against their granting server, feed results back, repeat. A call that needs
 * a person's approval, or one of the caller's own tools, becomes an action and
 * the loop stops there (outcome.paused); the run waits and carries on when
 * every call is answered. Bounded at 5 model turns; spend re-checked every iteration.
 */
async function runModelLoop(
    ctx: LoopContext,
    callModel: (messages: UnifiedMessage[]) => Promise<ModelCallResult>,
    hooks?: LoopHooks,
): Promise<LoopOutcome> {
    const { supabase, run, runId, organizationId, abortController, throwIfCancelled } = ctx;
    const { callMcpTool, mcpAuthHeaders, mcpIdentityHeaders } = await import('@/lib/embedded/mcp');
    const { parseConnectorHostedToolName } = await import('@/lib/embedded/connector-ops');
    const { parseMcpHostedToolName } = await import('@/lib/embedded/turn-tools');
    const { classifyTool } = await import('@/lib/embedded/tool-risk');
    const { checkEgress } = await import('@/lib/embedded/net-policy');
    const { enforceSpendGate } = await import('@/lib/embedded/budgets');
    // Customer-facing tenant identifier for the signed identity headers sent
    // on remote MCP tool calls (mcpIdentityHeaders).
    let tenantExternalId: string | null = null;
    if (run.tenant_id) {
        const { data: tenantRow } = await supabase.from('platform_tenants').select('external_id').eq('id', run.tenant_id).maybeSingle();
        tenantExternalId = (tenantRow as { external_id?: string | null } | null)?.external_id ?? null;
    }
    let loopMessages = [...ctx.baseMessages];
    let response: ModelCallResult | null = null;
    let totalPrompt = 0;
    let totalCompletion = 0;
    let totalProviderCost = 0;
    let totalCharge = 0;
    let totalGatewayMs = 0;
    let markupPercentage = 0;
    let model = '';
    let provider = '';
    const executedToolCalls: Array<{ tool: string; status: 'executed' | 'failed'; action_id: string }> = [...(ctx.priorToolCalls ?? [])];
    const pending: import('@/lib/embedded/run-pauses').PendingCall[] = [];
    const { RUN_PAUSE_TTL_MS } = await import('@/lib/embedded/run-pauses');
    /** Record a call the run waits on: an action, and action.required with what the call would do. */
    const waitFor = async (
        iteration: number,
        tc: { id: string; function: { name: string; arguments?: string } },
        opts: { risk: string; policy: Record<string, unknown>; runsOn: 'cencori' | 'client'; agentTool?: boolean; args: Record<string, unknown> },
    ) => {
        const executionKey = `run_${runId}_i${iteration}_${tc.id}`.slice(0, 64);
        const { data: action, error } = await supabase.from('actions').insert({
            project_id: run.project_id,
            tenant_id: run.tenant_id,
            run_id: runId,
            session_id: null,
            turn_number: null,
            tool_name: tc.function.name,
            risk_level: opts.risk,
            status: 'pending',
            sanitized_arguments: opts.args,
            approval_policy: opts.policy,
            expires_at: new Date(Date.now() + RUN_PAUSE_TTL_MS).toISOString(),
            execution_key: executionKey,
        }).select('id').single();
        const actionId = (action as { id: string } | null)?.id;
        if (error || !actionId) throw new Error(`Could not record the call to '${tc.function.name}' for approval`);
        pending.push({
            action_id: actionId, tool_call_id: tc.id, tool: tc.function.name, arguments: tc.function.arguments || '{}',
            runs_on: opts.runsOn, ...(opts.agentTool ? { agent_tool: true } : {}),
        });
        scheduleEmbeddedWebhook(run.project_id, 'action.required', {
            action_id: actionId, tool: tc.function.name, tenant_id: run.tenant_id ?? null, run_id: runId, session_id: null,
            risk_level: opts.risk, runs_on: opts.runsOn, arguments: opts.args, external_user_id: run.external_user_id ?? null,
        });
    };

    for (let iteration = ctx.startIteration ?? 0; ; iteration++) {
        if (abortController.signal.aborted) throw new Error('Chat request aborted');
        await throwIfCancelled();
        const startedAt = Date.now();
        response = await callModel(loopMessages);
        totalGatewayMs += Date.now() - startedAt;
        totalPrompt += response.usage.promptTokens;
        totalCompletion += response.usage.completionTokens;
        totalProviderCost += response.cost.providerCostUsd;
        totalCharge += response.cost.cencoriChargeUsd;
        markupPercentage = response.cost.markupPercentage;
        model = response.model;
        provider = response.provider;

        const calls = (response.toolCalls ?? []).filter((tc) => tc.function?.name);
        if (calls.length === 0 || iteration >= Math.max(MAX_TOOL_ITERATIONS, ctx.runAgentTools.toolset.maxIterations)) break;

        const spend = await enforceSpendGate(supabase as never, { projectId: run.project_id, tenantId: run.tenant_id, installationId: run.installation_id, agentId: run.agent_id });
        if (!spend.ok) {
            throw Object.assign(new Error(spend.message), { status: spend.status, code: spend.code });
        }

        const assistantCalls = calls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.function.name, arguments: tc.function.arguments } }));
        loopMessages = [...loopMessages, { role: 'assistant' as const, content: response.content || '', tool_calls: assistantCalls }];

        let progressed = false;
        for (const tc of calls) {
            const rule = ctx.ruleFor(tc.function.name);
            if (rule === 'deny') {
                loopMessages = [...loopMessages, { role: 'tool' as const, content: `Tool '${tc.function.name}' is not allowed on this installation.`, toolCallId: tc.id }];
                continue;
            }
            // The version's own tools (webhook and system) run directly. One
            // that needs approval waits for it, then runs when the run carries on.
            // The browser's submit waits too when the owner asked to confirm submits.
            if (ctx.runAgentTools.toolset.has(tc.function.name) && (rule === 'required' || ctx.runAgentTools.toolset.needsApproval(tc.function.name))) {
                let ownArgs: Record<string, unknown> = {};
                try { ownArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>; } catch { /* shown as sent */ }
                await waitFor(iteration, tc, { risk: 'write', policy: { agent_tool: true }, runsOn: 'cencori', agentTool: true, args: ownArgs });
                continue;
            }
            if (ctx.runAgentTools.toolset.has(tc.function.name)) {
                const outcome = await ctx.runAgentTools.toolset.run(
                    { id: tc.id, name: tc.function.name, args: tc.function.arguments || '{}' },
                    {
                        organizationId, projectId: run.project_id, agentId: run.agent_id, agentName: ctx.runAgentTools.agentName, surface: 'run', conversationId: runId,
                        endUserId: run.external_user_id, environment: runEnvironment(run),
                        transcript: loopMessages.map((m) => ({ role: m.role, content: m.content ?? '' })),
                        signal: abortController.signal,
                    },
                );
                loopMessages = [...loopMessages, { role: 'tool' as const, content: outcome.output, toolCallId: tc.id }];
                executedToolCalls.push({ tool: tc.function.name, status: outcome.ok ? 'executed' : 'failed', action_id: tc.id });
                await appendRunEvent(supabase as never, runId, 'tool_call.completed', { run_id: runId, tool: tc.function.name, action_id: tc.id, executed_by: 'host' });
                hooks?.onToolCompleted?.({ tool: tc.function.name, status: outcome.ok ? 'executed' : 'failed', action_id: tc.id });
                progressed = true;
                continue;
            }
            const parsed = parseMcpHostedToolName(tc.function.name);
            const parsedConn = parsed ? null : parseConnectorHostedToolName(tc.function.name);
            if (parsedConn) {
                const { findConnectorSnapshot, classifyConnectorOp, connectorOpInput } = await import('@/lib/embedded/connector-ops');
                const connSnap = findConnectorSnapshot(ctx.runConnector.snapshots, parsedConn.connShort);
                const operation = connSnap?.operations.find((o) => o.name === parsedConn.op);
                if (!connSnap || !operation) {
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: `Unknown tool '${tc.function.name}': operation not imported for this agent version`, toolCallId: tc.id }];
                    progressed = true;
                    continue;
                }
                const classification = classifyConnectorOp(operation.method);
                let args: Record<string, unknown> = {};
                try {
                    args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
                } catch {
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: `Invalid arguments JSON for '${tc.function.name}'`, toolCallId: tc.id }];
                    progressed = true;
                    continue;
                }
                if (rule ? rule === 'required' : classification.approval !== 'auto') {
                    await waitFor(iteration, tc, {
                        risk: classification.risk,
                        args,
                        runsOn: 'cencori',
                        // A managed tool is bound by its own name, so the approve route runs it, not an HTTP call.
                        policy: operation.managed
                            ? { connection_id: connSnap.id, managed_tool: operation.managed.tool, operation: operation.name }
                            : { connection_id: connSnap.id, op: { name: operation.name, method: operation.method, path: operation.path } },
                    });
                    continue;
                }
                if (connSnap.managed && operation.managed) {
                    // Run by Cencori on the owner's connected account; no base URL or egress to check.
                    const { runManagedTool } = await import('@/lib/embedded/managed-connectors');
                    const out = await runManagedTool({
                        organizationId,
                        owner: connSnap.managed.owner,
                        state: connSnap.managed.state,
                        tool: operation.managed.tool,
                        version: connSnap.managed.version,
                        args,
                        reference: `conn:${runId}:${tc.id}`.slice(0, 120),
                        endUser: { projectId: run.project_id, externalUserId: run.external_user_id, environment: runEnvironment(run) },
                    });
                    const status = out.ok ? 'executed' : 'failed';
                    loopMessages = [...loopMessages, {
                        role: 'tool' as const,
                        content: out.ok ? JSON.stringify(out.data ?? null).slice(0, 8000) : `Tool '${tc.function.name}' failed: ${out.error}`,
                        toolCallId: tc.id,
                    }];
                    executedToolCalls.push({ tool: tc.function.name, status, action_id: tc.id });
                    if (out.ok) await appendRunEvent(supabase as never, runId, 'tool_call.completed', { run_id: runId, tool: tc.function.name, action_id: tc.id, executed_by: 'host' });
                    hooks?.onToolCompleted?.({ tool: tc.function.name, status, action_id: tc.id });
                    progressed = true;
                    continue;
                }
                const connRow = ctx.runConnector.rows.get(connSnap.id.toLowerCase());
                let baseUrl = connSnap.baseUrl;
                if (connRow) baseUrl = ((connRow.metadata ?? {}) as { base_url?: string }).base_url ?? baseUrl;
                if (!connRow || !baseUrl) {
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: `Tool '${tc.function.name}' unavailable: connection has no base_url`, toolCallId: tc.id }];
                    executedToolCalls.push({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                    hooks?.onToolCompleted?.({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                    progressed = true;
                    continue;
                }
                const egress = await checkEgress(baseUrl, ctx.runNetPolicy);
                if (!egress.allowed) {
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: `Network policy denied connector egress to ${egress.host ?? 'unknown host'}: ${egress.reason}`, toolCallId: tc.id }];
                    executedToolCalls.push({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                    hooks?.onToolCompleted?.({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                    progressed = true;
                    continue;
                }
                try {
                    const { executeConnectorHttp } = await import('@/lib/embedded/tool-executor');
                    const out = await executeConnectorHttp(supabase as never, {
                        connection: connRow as { id: string; connector_slug?: string; encrypted_access_ref: string | null; encrypted_refresh_ref: string | null; expires_at: string | null },
                        organizationId,
                        connectorConfig: { ...((ctx.runConnector.configs.get((connRow.connector_slug as string) ?? '') ?? {}) as Record<string, unknown>), base_url: baseUrl },
                        input: connectorOpInput(operation, args),
                        executionKey: tc.id,
                    });
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: guardToolResult(JSON.stringify(out ?? null).slice(0, 8000), { projectId: run.project_id, tool: tc.function.name, actionId: tc.id, surface: 'run', agentId: run.agent_id, runId }), toolCallId: tc.id }];
                    executedToolCalls.push({ tool: tc.function.name, status: 'executed', action_id: tc.id });
                    await appendRunEvent(supabase as never, runId, 'tool_call.completed', { run_id: runId, tool: tc.function.name, action_id: tc.id, executed_by: 'host' });
                    hooks?.onToolCompleted?.({ tool: tc.function.name, status: 'executed', action_id: tc.id });
                    progressed = true;
                } catch (e) {
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: `Tool '${tc.function.name}' failed: ${(e instanceof Error ? e.message : 'unknown').slice(0, 500)}`, toolCallId: tc.id }];
                    executedToolCalls.push({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                    hooks?.onToolCompleted?.({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                    progressed = true;
                }
                continue;
            }
            // The caller's own tools: the run waits for the caller to run it and post the output.
            if (!parsed && ctx.clientToolNames.has(tc.function.name)) {
                let clientArgs: Record<string, unknown> = {};
                try {
                    clientArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
                } catch {
                    loopMessages = [...loopMessages, { role: 'tool' as const, content: `Invalid arguments JSON for '${tc.function.name}'`, toolCallId: tc.id }];
                    progressed = true;
                    continue;
                }
                await waitFor(iteration, tc, { risk: classifyTool(tc.function.name).risk, policy: { runs_on: 'client' }, runsOn: 'client', args: clientArgs });
                continue;
            }
            const server = parsed
                ? [...ctx.runSnapshots.values()].find((s) => s.id.replace(/-/g, '').toLowerCase().startsWith(parsed.serverShort.toLowerCase()) && s.tools.some((t) => t.name === parsed.tool))
                : undefined;
            if (!parsed || !server) {
                loopMessages = [...loopMessages, { role: 'tool' as const, content: `Unknown tool '${tc.function.name}': not granted by this agent version`, toolCallId: tc.id }];
                continue;
            }
            const needsApproval = rule ? rule === 'required' : ((ctx.runMcpTools.find((t) => (t as { function: { name: string } }).function.name === tc.function.name) as { needsApproval?: boolean } | undefined)?.needsApproval === true
                || classifyTool(parsed.tool).approval !== 'auto');
            let args: Record<string, unknown> = {};
            try {
                args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
            } catch {
                loopMessages = [...loopMessages, { role: 'tool' as const, content: `Invalid arguments JSON for '${tc.function.name}'`, toolCallId: tc.id }];
                continue;
            }
            if (needsApproval) {
                await waitFor(iteration, tc, { risk: classifyTool(parsed.tool).risk, policy: { mcp_server_id: server.id, mcp_tool: parsed.tool }, runsOn: 'cencori', args });
                continue;
            }
            const egress = await checkEgress(server.url, ctx.runNetPolicy);
            if (!egress.allowed) {
                loopMessages = [...loopMessages, { role: 'tool' as const, content: `Network policy denied MCP egress to ${egress.host ?? 'unknown host'}: ${egress.reason}`, toolCallId: tc.id }];
                executedToolCalls.push({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                continue;
            }
            try {
                // Connection credentials ride as Bearer; identity rides as
                // HMAC-signed end-user context headers (tenant/external_user_id).
                const headers = {
                    ...(await mcpAuthHeaders(supabase as never, run.project_id, organizationId, server.authConnectionId)),
                    ...(await mcpIdentityHeaders(supabase as never, server.id, organizationId, {
                        projectId: run.project_id,
                        tool: tc.function.name,
                        tenantId: run.tenant_id ? tenantExternalId : null,
                        externalUserId: run.external_user_id,
                        installationId: run.installation_id,
                        runId,
                    })),
                };
                const output = await callMcpTool({ url: server.url, headers, transport: server.transport === 'sse' ? 'sse' : 'streamable-http', tool: parsed.tool, args });
                const mcpText = typeof output === 'string' ? output.slice(0, 100_000) : JSON.stringify(output ?? null).slice(0, 8000);
                loopMessages = [...loopMessages, { role: 'tool' as const, content: guardToolResult(mcpText, { projectId: run.project_id, tool: tc.function.name, actionId: tc.id, surface: 'run', agentId: run.agent_id, runId }), toolCallId: tc.id }];
                executedToolCalls.push({ tool: tc.function.name, status: 'executed', action_id: tc.id });
                await appendRunEvent(supabase as never, runId, 'tool_call.completed', { run_id: runId, tool: tc.function.name, action_id: tc.id, executed_by: 'host' });
                // A call to a connected MCP server is priced per call (lib/billing/platform-pricing.ts).
                const { chargePlatformUsageLater } = await import('@/lib/billing/platform-pricing');
                const { mcpToolPlatformUsage } = await import('@/lib/embedded/agent-mcp');
                chargePlatformUsageLater({
                    ...mcpToolPlatformUsage(server as { name?: string; url?: string }, organizationId, run.project_id, `mcp:${runId}:${tc.id}`),
                    endUserId: run.external_user_id,
                    environment: runEnvironment(run),
                });
                hooks?.onToolCompleted?.({ tool: tc.function.name, status: 'executed', action_id: tc.id });
                progressed = true;
            } catch (e) {
                loopMessages = [...loopMessages, { role: 'tool' as const, content: `Tool '${tc.function.name}' failed: ${(e instanceof Error ? e.message : 'unknown').slice(0, 500)}`, toolCallId: tc.id }];
                executedToolCalls.push({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                hooks?.onToolCompleted?.({ tool: tc.function.name, status: 'failed', action_id: tc.id });
                progressed = true;
            }
        }

        if (pending.length > 0) {
            return {
                content: response.content, model, provider,
                totalPrompt, totalCompletion, totalProviderCost, totalCharge, totalGatewayMs, markupPercentage,
                executedToolCalls,
                paused: { messages: loopMessages, pending, iteration },
            };
        }
        if (!progressed) break;
    }
    if (!response) throw new Error('Provider produced no response');
    return {
        content: response.content, model, provider,
        totalPrompt, totalCompletion, totalProviderCost, totalCharge, totalGatewayMs, markupPercentage,
        executedToolCalls,
    };
}

/** The platform charge for a completed run: a delegation when a parent run started it. */
export function runPlatformUsage(
    run: Pick<RunRow, 'project_id' | 'agent_id'> & { parent_run_id?: unknown; external_user_id?: string | null; environment?: string | null },
    runId: string,
    organizationId: string,
    tier: string,
): import('@/lib/billing/platform-pricing').PlatformUsage {
    const delegated = typeof run.parent_run_id === 'string' && run.parent_run_id.length > 0;
    return {
        organizationId,
        meter: delegated ? 'runtime.delegations' : 'runtime.runs',
        reference: `run:${runId}`,
        endpoint: delegated ? 'runs.delegate' : 'runs.execute',
        detail: run.agent_id,
        projectId: run.project_id,
        tier,
        // The run's customer, billed on when the project charges its customers, in the run's environment.
        ...(run.external_user_id ? { endUserId: run.external_user_id, environment: runEnvironment(run) } : {}),
    };
}

type FinalizeArgs = {
    supabase: ReturnType<typeof createAdminClient>;
    run: RunRow;
    runId: string;
    organizationId: string;
    tier: import('@/lib/entitlements').SubscriptionTier;
    prep: PreparedRun;
    loop: LoopOutcome;
    executorStartedAt: number;
    finish: (patch: Record<string, unknown>, event: string, payload: Record<string, unknown>, webhook: string) => Promise<boolean>;
    /** Which stretch of model calls this is: a run that waited is charged once per stretch. */
    segment?: number;
    /** Totals of the stretches before this one. */
    prior?: import('@/lib/embedded/run-pauses').RunTotals;
};

/**
 * Charge and meter one stretch of a run's model calls: when it completes, or
 * when it stops to wait. A stretch after the first is its own request row.
 */
async function chargeRunSegment(args: FinalizeArgs): Promise<{ billingMs: number; meteringMs: number }> {
    const { supabase, run, runId, organizationId, tier, prep, loop } = args;
    const segment = args.segment ?? 1;
    const { chargeProjectUsageCredits } = await import('@/lib/project-credit-billing');
    // A managed-key run must debit the wallet just like direct Gateway
    // inference. Charge immediately after provider success, even if later
    // JSON validation fails or cancellation discards the model output.
    const billingStartedAt = Date.now();
    let charged = false;
    try {
        charged = await chargeProjectUsageCredits(organizationId, tier, loop.totalCharge, 'runs.execute', undefined, { detail: loop.model ? `${loop.model} · agent runs` : 'Agent runs', project_id: run.project_id, quantity: loop.totalPrompt + loop.totalCompletion });
    } catch {
        charged = false;
    }
    const billingMs = Date.now() - billingStartedAt;

    // Spend budgets read this row, so it must be committed before the run
    // becomes complete. This contains no prompts or KB snippets.
    const meteringStartedAt = Date.now();
    const usageRequestId = segment > 1 ? `run_${runId}_s${segment}` : `run_${runId}`;
    const { error: usageError } = await supabase.from('ai_requests').insert({
        project_id: run.project_id,
        api_key_id: null,
        environment: runEnvironment(run),
        endpoint: 'runs.execute',
        model: loop.model,
        provider: loop.provider,
        status: charged ? 'success' : 'error',
        prompt_tokens: loop.totalPrompt,
        completion_tokens: loop.totalCompletion,
        total_tokens: loop.totalPrompt + loop.totalCompletion,
        latency_ms: loop.totalGatewayMs,
        cost_usd: charged ? loop.totalCharge : 0,
        provider_cost_usd: loop.totalProviderCost,
        cencori_charge_usd: charged ? loop.totalCharge : 0,
        markup_percentage: loop.markupPercentage,
        tenant_id: run.tenant_id,
        agent_id: run.agent_id,
        installation_id: run.installation_id,
        run_id: runId,
        request_id: usageRequestId,
        request_payload: {},
        metadata: {
            run_timing_ms: { pre_gateway: prep.preGatewayMs, gateway_chat: loop.totalGatewayMs, billing: billingMs },
            ...(segment > 1 ? { run_segment: segment } : {}),
            ...(charged ? {} : { billing_reconciliation_required: true, reason: 'credit_deduction_failed' }),
        },
    });
    const meteringMs = Date.now() - meteringStartedAt;
    if (usageError) {
        console.warn('[EmbeddedRun] Inference log insert failed', { runId, code: usageError.code });
        throw new Error('billing_reconciliation_required:metering_failure');
    }

    if (!charged) throw new Error('billing_reconciliation_required:credit_deduction_failed');
    // Bill the stretch to the run's customer when the project charges its customers.
    // Keyed to the row's request id, so a retried segment is billed once.
    const customer = run.external_user_id?.trim();
    if (customer) {
        const { projectBillsEndUsers, meterEndUser, resellerCostBasisUsd } = await import('@/lib/end-user-billing');
        if (await projectBillsEndUsers(run.project_id)) {
            meterEndUser({
                projectId: run.project_id,
                externalUserId: customer,
                ref: `req:${usageRequestId}`,
                environment: runEnvironment(run),
                kind: 'model',
                meter: 'runs.execute',
                model: loop.model,
                promptTokens: loop.totalPrompt,
                completionTokens: loop.totalCompletion,
                providerCostUsd: loop.totalProviderCost,
                costBasisUsd: resellerCostBasisUsd({ providerUsd: loop.totalProviderCost, cencoriChargeUsd: loop.totalCharge }),
            });
        }
    }
    // The project spend cap reads this counter (lib/budgets.ts). Gateway calls
    // add to it in incrementUsage; a run is billed here instead, so add it here.
    const { incrementSpendCounter } = await import('@/lib/budgets');
    incrementSpendCounter(run.project_id, loop.totalCharge);
    return { billingMs, meteringMs };
}
/**
 * Shared completion path: charge, meter, validate output, finish. Totals
 * accumulate across tool-loop iterations in both sync and streaming modes.
 */
async function finalizeRunExecution(args: FinalizeArgs): Promise<void> {
    await releaseRunBrowser(args.run.project_id, args.runId);
    const { supabase, run, runId, organizationId, tier, prep, loop, executorStartedAt, finish } = args;
    const { billingMs, meteringMs } = await chargeRunSegment(args);
    const { addTotals, ZERO_TOTALS } = await import('@/lib/embedded/run-pauses');
    const totals = addTotals(args.prior ?? ZERO_TOTALS, loop);

    let output: unknown = loop.content;
    if (prep.wantsJson) {
        // Strict contract: a requested json_schema must be satisfied or the
        // run fails loudly. Silent parse_error completions hid model
        // non-compliance from customers.
        const schema = prep.responseFormat?.json_schema?.schema ?? {};
        let parsed: unknown;
        try {
            parsed = JSON.parse(loop.content);
        } catch {
            throw new Error('Model output was not valid JSON for the requested json_schema');
        }
        const violations = validateJsonSchema(schema, parsed);
        if (violations.length > 0) {
            throw new Error(`Model output failed response schema: ${violations.slice(0, 3).join('; ')}`);
        }
        output = parsed;
    }
    const outputRef = {
        type: (prep.input && typeof prep.input === 'object' && !Array.isArray(prep.input) ? (prep.input as { type?: string }).type : undefined) ?? 'result',
        output,
        model: loop.model,
        provider: loop.provider,
        agent_version_id: prep.runtime.versionId,
        agent_version: prep.runtime.version,
        reasoning_effort_applied: prep.reasoningEffort ?? null,
        knowledge_citations: prep.citations,
        skills_used: prep.runSkillIds,
        skills_failed: prep.skillsFailed,
        manifest_tools: ((prep.runtime.config ?? {}) as { tools?: unknown }).tools ?? [],
        manifest_policy: ((prep.runtime.config ?? {}) as { policy?: unknown }).policy ?? { browser: { enabled: false }, network: { mode: 'none', allowed_hosts: [] } },
        usage: {
            promptTokens: totals.prompt,
            completionTokens: totals.completion,
            totalTokens: totals.prompt + totals.completion,
        },
        cost: {
            providerCostUsd: totals.providerCost,
            cencoriChargeUsd: totals.charge,
            markupPercentage: loop.markupPercentage,
        },
        tool_calls: loop.executedToolCalls,
    };

    const finalizationStartedAt = Date.now();
    const completed = await finish(
        { status: 'completed', output_ref: outputRef, completed_at: new Date().toISOString() },
        'run.completed',
        { run_id: runId, model: loop.model, citations: prep.citations.length },
        'run.completed',
    );
    if (completed) {
        // The run itself is priced on top of its model calls (lib/billing/platform-pricing.ts):
        // once, when it completes. A subagent's run is a delegation.
        const { chargePlatformUsageLater } = await import('@/lib/billing/platform-pricing');
        chargePlatformUsageLater(runPlatformUsage(run, runId, organizationId, tier));
        const createdAt = Date.parse(String(run.created_at ?? ''));
        console.info('[EmbeddedRun] timing', {
            runId,
            queueMs: Number.isFinite(createdAt) ? executorStartedAt - createdAt : null,
            preGatewayMs: prep.preGatewayMs,
            gatewayChatMs: loop.totalGatewayMs,
            billingMs,
            meteringMs,
            finalizationMs: Date.now() - finalizationStartedAt,
            totalExecutorMs: Date.now() - executorStartedAt,
        });
    }
}

/** A finished run lets go of its browser (lib/browser): charged by the minute until then. */
async function releaseRunBrowser(projectId: string, runId: string): Promise<void> {
    try {
        const { releaseConversationBrowser } = await import('@/lib/browser/agent-browser');
        await releaseConversationBrowser(projectId, runId);
    } catch (error) {
        console.warn('[runs] could not release the browser', error instanceof Error ? error.message : 'unknown');
    }
}

async function recordRunFailure(args: {
    supabase: ReturnType<typeof createAdminClient>;
    run: RunRow;
    runId: string;
    attemptedModel: string | null;
    executorStartedAt: number;
}, e: unknown): Promise<void> {
    const { supabase, run, runId, attemptedModel, executorStartedAt } = args;
    await releaseRunBrowser(run.project_id, runId);
    const message = e instanceof Error ? e.message : 'Run failed';
    const providerTimeout = attemptedModel !== null && /timed out after \d+ms/.test(message);
    const errorText = providerTimeout ? `billing_reconciliation_required:provider_timeout; ${message}` : message;
    if (providerTimeout) {
        try {
            const { error: reconciliationError } = await supabase.from('ai_requests').insert({
                project_id: run.project_id,
                api_key_id: null,
                environment: runEnvironment(run),
                endpoint: 'runs.execute',
                model: attemptedModel,
                provider: 'unknown',
                status: 'error',
                prompt_tokens: 0,
                completion_tokens: 0,
                total_tokens: 0,
                latency_ms: Date.now() - executorStartedAt,
                cost_usd: 0,
                provider_cost_usd: 0,
                cencori_charge_usd: 0,
                tenant_id: run.tenant_id,
                agent_id: run.agent_id,
                installation_id: run.installation_id,
                run_id: runId,
                request_id: `run_${runId}`,
                request_payload: {},
                metadata: { billing_reconciliation_required: true, reason: 'provider_timeout' },
            });
            // Not billed to the run's customer: this row is a failure at $0 (failed work is free,
            // and the gateway bills customers only for successful rows).
            if (reconciliationError) console.warn('[EmbeddedRun] Reconciliation log insert failed', { runId, code: reconciliationError.code });
        } catch {
            console.warn('[EmbeddedRun] Reconciliation log unavailable', { runId });
        }
    }
    const applied = await (async () => {
        const { data: done } = await supabase.from('embedded_runs').update({ status: 'failed', error: errorText.slice(0, 1000), completed_at: new Date().toISOString() }).eq('id', runId).eq('status', 'running').select('id').maybeSingle();
        return Boolean(done);
    })();
    if (applied) {
        await appendRunEvent(supabase as never, runId, 'run.failed', { run_id: runId, error: errorText.slice(0, 500) });
        scheduleEmbeddedWebhook(run.project_id, 'run.failed', { run_id: runId, error: errorText.slice(0, 300) });
    }
}
type ResumeInput = {
    state: import('@/lib/embedded/run-pauses').RunPauseState;
    answers: Map<string, import('@/lib/embedded/run-pauses').ActionAnswer>;
};

/**
 * Stop a run to wait: charge the stretch so far, keep its place, move it to
 * requires_action. False when the run was cancelled meanwhile.
 */
async function pauseRun(args: FinalizeArgs & { paused: NonNullable<LoopOutcome['paused']> }): Promise<boolean> {
    const { supabase, run, runId, prep, loop, paused } = args;
    await chargeRunSegment(args);
    const { addTotals, ZERO_TOTALS, RUN_PAUSE_TTL_MS, requiredActions } = await import('@/lib/embedded/run-pauses');
    const state: import('@/lib/embedded/run-pauses').RunPauseState = {
        v: 1,
        messages: paused.messages,
        pending: paused.pending,
        iteration: paused.iteration,
        segment: (args.segment ?? 1) + 1,
        executed_tool_calls: loop.executedToolCalls,
        citations: prep.citations,
        totals: addTotals(args.prior ?? ZERO_TOTALS, loop),
    };
    const { error } = await supabase.from('embedded_run_pauses' as never).upsert({
        run_id: runId, project_id: run.project_id, state, expires_at: new Date(Date.now() + RUN_PAUSE_TTL_MS).toISOString(),
    } as never, { onConflict: 'run_id' });
    if (error) throw new Error(`Could not keep the run's place while it waits: ${error.message}`);
    const actions = requiredActions(paused.pending);
    const { data: done } = await supabase.from('embedded_runs')
        .update({ status: 'requires_action', output_ref: { type: 'requires_action', required_actions: actions } })
        .eq('id', runId).eq('status', 'running').select('id').maybeSingle();
    if (!done) {
        await supabase.from('embedded_run_pauses' as never).delete().eq('run_id', runId);
        return false;
    }
    await appendRunEvent(supabase as never, runId, 'run.requires_action', { run_id: runId, actions });
    scheduleEmbeddedWebhook(run.project_id, 'run.requires_action', { run_id: runId, agent_id: run.agent_id, external_user_id: run.external_user_id ?? null, actions });
    return true;
}

/**
 * Run (or carry on) a claimed run: prepare, model loop, then complete, fail
 * or stop to wait. Shared by a new run and one resuming after a wait.
 */
async function driveRun(supabase: ReturnType<typeof createAdminClient>, runId: string, run: RunRow, resume?: ResumeInput): Promise<'paused' | 'done'> {
    const executorStartedAt = Date.now();
    let attemptedModel: string | null = null;
    // Cancellation signal: the cancel route aborts this controller so the
    // in-flight provider call stops and failover suppresses retries. The
    // conditional terminal writes below still let a concurrent cancel win.
    const abortController = new AbortController();
    registerRunController(runId, abortController);
    // Cross-instance backstop: the abort registry only signals this
    // process. Re-reading status at phase boundaries stops cancelled work
    // anywhere; the conditional terminal writes still decide the outcome.
    const throwIfCancelled = async () => {
        const { data } = await supabase.from('embedded_runs').select('status').eq('id', runId).maybeSingle();
        if ((data as { status?: string } | null)?.status !== 'running') throw new Error('Chat request aborted');
    };
    if (resume) {
        await appendRunEvent(supabase as never, runId, 'run.resumed', { run_id: runId });
        scheduleEmbeddedWebhook(run.project_id, 'run.resumed', { run_id: runId, agent_id: run.agent_id });
    } else {
        await appendRunEvent(supabase as never, runId, 'run.started', { run_id: runId });
        scheduleEmbeddedWebhook(run.project_id, 'run.started', { run_id: runId, agent_id: run.agent_id });
    }

    // Conditional terminal write: verified so a concurrent cancel wins and the
    // model result is discarded instead of overwriting the cancelled state.
    const finish = async (patch: Record<string, unknown>, event: string, payload: Record<string, unknown>, webhook: string): Promise<boolean> => {
        const { data: done } = await supabase.from('embedded_runs').update(patch).eq('id', runId).eq('status', 'running').select('id').maybeSingle();
        if (!done) return false;
        await appendRunEvent(supabase as never, runId, event, payload);
        scheduleEmbeddedWebhook(run.project_id, webhook, { run_id: runId, agent_id: run.agent_id });
        return true;
    };

    try {
        const { prep } = await prepareRunExecution({ supabase, run, runId, executorStartedAt, ...(resume ? { resume: { citations: resume.state.citations } } : {}) });
        attemptedModel = prep.model;
        const { organizationId, tier, config, model, reasoningEffort, pinnedConnectionId } = prep;
        const { executeGatewayChat } = await import('@/lib/gateway/chat-executor');
        const tools = allRunTools(prep);
        const callModel = async (messages: UnifiedMessage[]): Promise<ModelCallResult> => {
            const r = await executeGatewayChat({
                supabase: supabase as never,
                projectId: run.project_id,
                organizationId,
                tier,
                request: {
                    messages,
                    model,
                    temperature: config.temperature ?? undefined,
                    maxTokens: config.max_output_tokens ?? undefined,
                    signal: abortController.signal,
                    ...(reasoningEffort ? { reasoningEffort } : {}),
                    ...(tools.length > 0 ? { tools: tools as never } : {}),
                },
                requestId: `run_${runId}`,
                ...(pinnedConnectionId ? { pinnedConnectionId } : {}),
            });
            return {
                content: r.content,
                toolCalls: r.toolCalls ?? [],
                usage: r.usage,
                cost: r.cost,
                model: r.model,
                provider: r.provider,
            };
        };

        // Carrying on: answer each call the run waited on, then the model goes on from there.
        let baseMessages = prep.baseMessages;
        let priorToolCalls: LoopOutcome['executedToolCalls'] = [];
        if (resume) {
            const { answerFor } = await import('@/lib/embedded/run-pauses');
            const answered: UnifiedMessage[] = [];
            priorToolCalls = [...resume.state.executed_tool_calls];
            for (const call of resume.state.pending) {
                const answer = answerFor(call, resume.answers.get(call.action_id), { projectId: run.project_id, agentId: run.agent_id, runId });
                let content = answer.content;
                let status = answer.status;
                if (answer.runHere) {
                    try {
                        const outcome = await prep.runAgentTools.toolset.run(
                            { id: call.tool_call_id, name: call.tool, args: call.arguments || '{}' },
                            {
                                organizationId, projectId: run.project_id, agentId: run.agent_id, agentName: prep.runAgentTools.agentName, surface: 'run', conversationId: runId,
                                endUserId: run.external_user_id, environment: runEnvironment(run),
                                transcript: (resume.state.messages as UnifiedMessage[]).map((m) => ({ role: m.role, content: m.content ?? '' })),
                                signal: abortController.signal,
                            },
                        );
                        content = outcome.output;
                        status = outcome.ok ? 'executed' : 'failed';
                        await supabase.from('actions').update({ status: outcome.ok ? 'executed' : 'failed', result: { tool: call.tool, output: outcome.output.slice(0, 8000) } }).eq('id', call.action_id);
                    } catch (e) {
                        content = `Tool '${call.tool}' failed: ${(e instanceof Error ? e.message : 'unknown').slice(0, 500)}`;
                        status = 'failed';
                    }
                }
                if (answer.flagged) {
                    await appendRunEvent(supabase as never, runId, 'tool_result.flagged', { run_id: runId, tool: call.tool, action_id: call.action_id, injection_risk: answer.flagged.injection_risk, patterns: answer.flagged.patterns });
                }
                answered.push({ role: 'tool' as const, content, toolCallId: call.tool_call_id });
                priorToolCalls.push({ tool: call.tool, status, action_id: call.action_id });
                await appendRunEvent(supabase as never, runId, 'tool_call.completed', { run_id: runId, tool: call.tool, action_id: call.action_id, executed_by: call.runs_on === 'client' ? 'client' : 'host', status });
            }
            baseMessages = [...(resume.state.messages as UnifiedMessage[]), ...answered];
        }

        const loop = await runModelLoop(
            {
                supabase, run, runId,
                baseMessages,
                runMcpTools: prep.runMcpTools,
                ruleFor: prep.ruleFor,
                runAgentTools: prep.runAgentTools,
                runSnapshots: prep.runSnapshots,
                runConnector: prep.runConnector,
                runNetPolicy: prep.runNetPolicy,
                organizationId,
                abortController,
                throwIfCancelled,
                clientToolNames: prep.clientToolNames,
                ...(resume ? { startIteration: resume.state.iteration + 1, priorToolCalls } : {}),
            },
            callModel,
        );
        const segmentArgs = {
            supabase, run, runId, organizationId, tier, prep, loop, executorStartedAt, finish,
            segment: resume?.state.segment ?? 1,
            ...(resume ? { prior: resume.state.totals } : {}),
        };
        if (loop.paused) return (await pauseRun({ ...segmentArgs, paused: loop.paused })) ? 'paused' : 'done';
        await finalizeRunExecution(segmentArgs);
    } catch (e) {
        await recordRunFailure({ supabase, run, runId, attemptedModel, executorStartedAt }, e);
    } finally {
        unregisterRunController(runId);
    }
    return 'done';
}

export async function executeRun(runId: string): Promise<void> {
    const supabase = createAdminClient();
    // Atomic claim: only one executor moves queued → running. A run that was
    // cancelled (or picked up twice) matches zero rows here and is left alone —
    // this closes the cancel-then-complete overwrite race.
    const { data: claimed } = await supabase
        .from('embedded_runs')
        .update({ status: 'running', started_at: new Date().toISOString() })
        .eq('id', runId)
        .eq('status', 'queued')
        .select('*')
        .maybeSingle();
    if (!claimed) return;
    const outcome = await driveRun(supabase, runId, claimed as RunRow);
    // A call may have been answered before the run finished stopping.
    if (outcome === 'paused') await resumeRunIfReady(runId);
}

/**
 * Carry on a waiting run once every call it waits on is answered. Called
 * after an action is approved, rejected or given its output, and by the
 * sweep when the wait runs out (`expired`: unanswered calls count as not run).
 */
export async function resumeRunIfReady(runId: string, opts: { expired?: boolean } = {}): Promise<'resumed' | 'waiting' | 'not_waiting'> {
    const supabase = createAdminClient();
    const { data: pause } = await supabase.from('embedded_run_pauses' as never).select('state').eq('run_id', runId).maybeSingle();
    if (!pause) return 'not_waiting';
    const state = (pause as { state: import('@/lib/embedded/run-pauses').RunPauseState }).state;
    const { actionAnswered } = await import('@/lib/embedded/run-pauses');
    const ids = state.pending.map((p) => p.action_id);
    const { data: rows } = ids.length > 0
        ? await supabase.from('actions').select('id, status, result, error').in('id', ids)
        : { data: [] };
    const answers = new Map(((rows ?? []) as import('@/lib/embedded/run-pauses').ActionAnswer[]).map((r) => [r.id, r]));
    if (opts.expired) {
        for (const id of ids) {
            const a = answers.get(id);
            if (!actionAnswered(a)) answers.set(id, { id, status: 'expired', result: null, error: null });
        }
    } else if (!state.pending.every((p) => actionAnswered(answers.get(p.action_id)))) {
        return 'waiting';
    }
    const { data: claimed } = await supabase.from('embedded_runs')
        .update({ status: 'running', output_ref: null })
        .eq('id', runId).eq('status', 'requires_action').select('*').maybeSingle();
    if (!claimed) return 'not_waiting';
    await supabase.from('embedded_run_pauses' as never).delete().eq('run_id', runId);
    const outcome = await driveRun(supabase, runId, claimed as RunRow, { state, answers });
    if (outcome === 'paused') await resumeRunIfReady(runId);
    return 'resumed';
}

/**
 * Runs that waited longer than a day carry on without the unanswered calls
 * (the model is told they were not run). Pending actions are marked expired.
 * Run from the agent-schedules cron tick.
 */
export async function sweepExpiredRunPauses(deadline: number): Promise<{ resumed: number; cleared: number }> {
    const supabase = createAdminClient();
    const counts = { resumed: 0, cleared: 0 };
    const { data } = await supabase.from('embedded_run_pauses' as never).select('run_id, project_id, state').lt('expires_at', new Date().toISOString()).limit(25);
    for (const row of (data ?? []) as Array<{ run_id: string; project_id: string; state: import('@/lib/embedded/run-pauses').RunPauseState }>) {
        if (Date.now() > deadline) break;
        const { data: runRow } = await supabase.from('embedded_runs').select('status').eq('id', row.run_id).maybeSingle();
        if ((runRow as { status?: string } | null)?.status !== 'requires_action') {
            // Cancelled (or gone) while it waited: nothing to carry on.
            await supabase.from('embedded_run_pauses' as never).delete().eq('run_id', row.run_id);
            counts.cleared++;
            continue;
        }
        const ids = row.state.pending.map((p) => p.action_id);
        const { data: expired } = ids.length > 0
            ? await supabase.from('actions').update({ status: 'expired', resolved_at: new Date().toISOString() }).in('id', ids).eq('status', 'pending').select('id, tool_name, tenant_id, run_id, session_id')
            : { data: [] };
        for (const a of (expired ?? []) as Array<{ id: string; tool_name: string; tenant_id: string | null; run_id: string | null; session_id: string | null }>) {
            scheduleEmbeddedWebhook(row.project_id, 'action.expired', { action_id: a.id, tool: a.tool_name, tenant_id: a.tenant_id, run_id: a.run_id, session_id: a.session_id });
        }
        if ((await resumeRunIfReady(row.run_id, { expired: true })) === 'resumed') counts.resumed++;
    }
    return counts;
}

export type StreamEmit = (event: string, data: Record<string, unknown>) => void;

/**
 * Streaming execution: same claim/prepare/loop/finalize as sync runs, but
 * model deltas stream word-by-word over SSE as they arrive. The streamed
 * text is informational — billing, metering, and the terminal run row are
 * identical to a sync run.
 */
export async function executeRunStream(runId: string, emit: StreamEmit): Promise<void> {
    const executorStartedAt = Date.now();
    let attemptedModel: string | null = null;
    let pausedHere = false;
    const supabase = createAdminClient();
    const abortController = new AbortController();
    registerRunController(runId, abortController);
    const throwIfCancelled = async () => {
        const { data } = await supabase.from('embedded_runs').select('status').eq('id', runId).maybeSingle();
        if ((data as { status?: string } | null)?.status !== 'running') throw new Error('Chat request aborted');
    };
    try {
        const claim = await (async () => {
            const { data: claimed } = await supabase
                .from('embedded_runs')
                .update({ status: 'running', started_at: new Date().toISOString() })
                .eq('id', runId)
                .eq('status', 'queued')
                .select('*')
                .maybeSingle();
            return claimed;
        })();
        if (!claim) {
            emit('run.failed', { run_id: withPrefix('run', runId), error: 'Run is no longer queued (likely cancelled)' });
            return;
        }
        const run = claim as RunRow;
        emit('run.started', { run_id: withPrefix('run', runId), agent_id: run.agent_id });
        const finish = async (patch: Record<string, unknown>, event: string, payload: Record<string, unknown>, webhook: string): Promise<boolean> => {
            const { data: done } = await supabase.from('embedded_runs').update(patch).eq('id', runId).eq('status', 'running').select('id').maybeSingle();
            if (!done) return false;
            await appendRunEvent(supabase as never, runId, event, payload);
            scheduleEmbeddedWebhook(run.project_id, webhook, { run_id: runId, agent_id: run.agent_id });
            return true;
        };
        const { prep } = await prepareRunExecution({ supabase, run, runId, executorStartedAt });
        attemptedModel = prep.model;
        const { resolveGatewayProvider } = await import('@/lib/gateway/providers-setup');
        const { streamGatewayChat } = await import('@/lib/gateway/chat-executor');
        const { settleStreamUsage } = await import('@/lib/gateway/stream-usage');
        const { calculateGatewayCharge } = await import('@/lib/gateway/model-access');
        const { estimateTokenCount } = await import('@/lib/providers/utils');
        const resolved = await resolveGatewayProvider({
            supabase: supabase as never,
            projectId: run.project_id,
            organizationId: prep.organizationId,
            requestedModel: prep.model,
            pinnedConnectionId: prep.pinnedConnectionId,
            autoRouterInput: {
                text: prep.baseMessages?.map((m) => m.content ?? '').join('\n') ?? null,
                tools: allRunTools(prep) as never,
                hasImage: false,
            },
        });
        const pricing = await resolved.provider.getPricing(resolved.model);
        const callModel = async (messages: UnifiedMessage[]): Promise<ModelCallResult> => {
            if (abortController.signal.aborted) throw new Error('Chat request aborted');
            let content = '';
            const calls = new Map<string, { id: string; name: string; args: string }>();
            let reported: import('@/lib/providers/base').TokenUsage | undefined;
            let chunkModel = resolved.model;
            let chunkProvider = resolved.providerName;
            for await (const chunk of streamGatewayChat({
                supabase: supabase as never,
                projectId: run.project_id,
                organizationId: prep.organizationId,
                tier: prep.tier,
                request: {
                    messages,
                    model: resolved.model,
                    temperature: prep.config.temperature ?? undefined,
                    maxTokens: prep.config.max_output_tokens ?? undefined,
                    stream: true,
                    signal: abortController.signal,
                    ...(prep.reasoningEffort ? { reasoningEffort: prep.reasoningEffort } : {}),
                    ...(allRunTools(prep).length > 0 ? { tools: allRunTools(prep) as never } : {}),
                },
                resolved: resolved as never,
                requestId: `run_${runId}`,
            })) {
                if (chunk.delta) {
                    content += chunk.delta;
                    emit('text.delta', { run_id: withPrefix('run', runId), delta: chunk.delta });
                }
                for (const tc of chunk.toolCalls ?? []) {
                    const key = tc.id || `tc_${calls.size}`;
                    const entry = calls.get(key) ?? { id: key, name: '', args: '' };
                    if (tc.function?.name) entry.name += tc.function.name;
                    if (tc.function?.arguments) entry.args += tc.function.arguments;
                    calls.set(key, entry);
                }
                if (chunk.usage) reported = chunk.usage;
                if (chunk.actualModel) chunkModel = chunk.actualModel;
                if (chunk.actualProvider) chunkProvider = chunk.actualProvider;
            }
            const settled = await settleStreamUsage({
                reported,
                pricing,
                estimate: async () => {
                    const promptText = messages.map((m) => m.content || '').join(' ');
                    try {
                        return {
                            promptTokens: await resolved.provider.countTokens(promptText, chunkModel),
                            completionTokens: await resolved.provider.countTokens(content, chunkModel),
                        };
                    } catch {
                        return {
                            promptTokens: Math.max(1, Math.ceil(promptText.length / 4)),
                            completionTokens: Math.max(1, Math.ceil(content.length / 4)),
                        };
                    }
                },
            });
            const { cencoriChargeUsd, markupPercentage } = calculateGatewayCharge(
                settled.providerCostUsd, pricing, resolved.billingMode,
            );
            return {
                content,
                toolCalls: [...calls.values()]
                    .filter((c) => c.name)
                    .map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.args } })),
                usage: { promptTokens: settled.promptTokens, completionTokens: settled.completionTokens, totalTokens: settled.totalTokens },
                cost: { providerCostUsd: settled.providerCostUsd, cencoriChargeUsd, markupPercentage },
                model: chunkModel,
                provider: chunkProvider,
            };
        };
        const loop = await runModelLoop(
            {
                supabase, run, runId,
                baseMessages: prep.baseMessages,
                runMcpTools: prep.runMcpTools,
                ruleFor: prep.ruleFor,
                runAgentTools: prep.runAgentTools,
                runSnapshots: prep.runSnapshots,
                runConnector: prep.runConnector,
                runNetPolicy: prep.runNetPolicy,
                organizationId: prep.organizationId,
                abortController,
                throwIfCancelled,
                clientToolNames: prep.clientToolNames,
            },
            callModel,
            {
                onToolCompleted: (info) => emit('tool_call.completed', { run_id: withPrefix('run', runId), ...info }),
            },
        );
        if (loop.paused) {
            // The stream ends here; the run carries on in the background once every call is answered.
            if (await pauseRun({ supabase, run, runId, organizationId: prep.organizationId, tier: prep.tier, prep, loop, executorStartedAt, finish, paused: loop.paused })) {
                const { requiredActions } = await import('@/lib/embedded/run-pauses');
                emit('run.requires_action', { run_id: withPrefix('run', runId), status: 'requires_action', actions: requiredActions(loop.paused.pending) });
                pausedHere = true;
            }
            return;
        }
        await finalizeRunExecution(
            { supabase, run, runId, organizationId: prep.organizationId, tier: prep.tier, prep, loop, executorStartedAt, finish },
        );
        emit('run.completed', {
            run_id: withPrefix('run', runId),
            status: 'completed',
            output: loop.content,
            usage: { prompt_tokens: loop.totalPrompt, completion_tokens: loop.totalCompletion, total_tokens: loop.totalPrompt + loop.totalCompletion },
        });
    } catch (e) {
        const message = e instanceof Error ? e.message : 'Run failed';
        await recordRunFailure({ supabase, runId, attemptedModel, executorStartedAt } as never, e).catch(() => undefined);
        emit('run.failed', { run_id: withPrefix('run', runId), error: message.slice(0, 500) });
    } finally {
        unregisterRunController(runId);
    }
    // A call may have been answered before the run finished stopping.
    if (pausedHere) await resumeRunIfReady(runId).catch(() => undefined);
}

// POST /v1/agents/:agentId/runs — idempotent background run creation.