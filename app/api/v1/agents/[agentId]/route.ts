import { getAuthUser } from "@/lib/auth/get-auth-user";
import { createClient } from "@/lib/data/supabase-js";
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { validateGatewayRequest, handleCorsPreFlight, type GatewayContext } from '@/lib/gateway-middleware';
import { extractCencoriApiKeyFromHeaders } from '@/lib/api-keys';
import { presentAgentTools, withWidgets } from '@/lib/gateway/agent-widgets';
import { invalidateAgentConfig } from '@/lib/config-cache';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

const respondError = (status: number, message: string, code = 'invalid_request_error') => {
    // Every response carries a correlation ID (header + body): legacy
    // identity ops previously emitted neither.
    const requestId = crypto.randomUUID();
    const res = NextResponse.json(
        { error: { message, type: 'invalid_request_error', code, request_id: requestId }, status: 'failed' },
        { status }
    );
    res.headers.set('X-Request-Id', requestId);
    return res;
};

const respondOk = (body: unknown, status = 200) => {
    const res = NextResponse.json(body, { status });
    res.headers.set('X-Request-Id', crypto.randomUUID());
    return res;
};

async function resolveProjectForAgent(
    adminClient: ReturnType<typeof createAdminClient>,
    agentId: string,
    userId: string | null,
    gatewayCtx: GatewayContext | null,
    need: 'read' | 'manage',
): Promise<{ projectId: string; orgId: string } | NextResponse> {
    const { data: agent, error } = await adminClient
        .from('agents')
        .select('id, project_id, projects!inner(organization_id)')
        .eq('id', agentId)
        .single();

    if (error || !agent) return respondError(404, 'Agent not found', 'agent_not_found');

    const agentProject = agent.projects as unknown as { organization_id: string };
    const projectId = agent.project_id;
    const orgId = agentProject.organization_id;

    if (gatewayCtx) {
        if (gatewayCtx.projectId !== projectId) {
            return respondError(403, 'API key does not have access to this agent', 'forbidden');
        }
        return { projectId, orgId };
    }

    if (userId) {
        const { data: userProject } = await adminClient
            .from('projects')
            .select(`id, organizations!inner(owner_id)`)
            .eq('id', projectId)
            .single();

        if (!userProject) return respondError(404, 'Project not found', 'project_not_found');

        const ownerId = (userProject.organizations as { owner_id?: string }).owner_id;
        let hasAccess = ownerId === userId;
        if (!hasAccess) {
            const { data: member } = await adminClient
                .from('organization_members')
                .select('role')
                .eq('organization_id', orgId)
                .eq('user_id', userId)
                .single();
            hasAccess = !!member;
            // Reading is open to any member; changing agents is for owners and admins, as in the console.
            if (member && need === 'manage' && !['owner', 'admin'].includes(member.role as string)) {
                return respondError(403, 'Only owners and admins can change agents', 'forbidden');
            }
        }

        if (!hasAccess) return respondError(403, 'Unauthorized for this agent', 'forbidden');
        return { projectId, orgId };
    }

    return respondError(401, 'Unauthorized', 'unauthorized');
}

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ agentId: string }> }
) {
    try {
        const { agentId } = await params;
        const providedApiKey = extractCencoriApiKeyFromHeaders(req.headers);
        const adminClient = createAdminClient();
        let gatewayCtx: GatewayContext | null = null;
        let userId: string | null = null;

        if (providedApiKey) {
            const validation = await validateGatewayRequest(req);
            if (!validation.success) return validation.response;
            if (validation.context.keyType !== 'secret') {
                return respondError(403, 'Agent management requires a secret API key', 'secret_key_required');
            }
            gatewayCtx = validation.context;
        } else {
            const authHeader = req.headers.get('Authorization');
            if (!authHeader) return respondError(401, 'Missing API key or Authorization header', 'unauthorized');
            const userClient = createClient(supabaseUrl, supabaseAnonKey, {
                global: { headers: { Authorization: authHeader } },
            });
            const { data: { user }, error: authError } = await getAuthUser(userClient);
            if (authError || !user) return respondError(401, 'Unauthorized', 'unauthorized');
            userId = user.id;
        }

        const access = await resolveProjectForAgent(adminClient, agentId, userId, gatewayCtx, 'read');
        if (access instanceof NextResponse) return access;

        const { data: agent, error } = await adminClient
            .from('agents')
            .select('id, name, description, is_active, shadow_mode, created_at, updated_at')
            .eq('id', agentId)
            .single();

        if (error || !agent) return respondError(404, 'Agent not found', 'agent_not_found');

        const { data: agentConfig } = await adminClient
            .from('agent_configs')
            .select('model, system_prompt, tools, temperature, approval_policy')
            .eq('agent_id', agentId)
            .single();

        return respondOk({
            id: agent.id,
            name: agent.name,
            description: agent.description,
            is_active: agent.is_active,
            shadow_mode: agent.shadow_mode,
            created_at: agent.created_at,
            updated_at: agent.updated_at,
            config: {
                model: agentConfig?.model ?? null,
                system_prompt: agentConfig?.system_prompt ?? null,
                ...presentAgentTools(agentConfig?.tools as string[] | null),
                temperature: agentConfig?.temperature ?? null,
                approval_policy: (agentConfig as { approval_policy?: unknown } | null)?.approval_policy ?? null,
            },
        });
    } catch (error: unknown) {
        console.error('[Agents API] Error:', error);
        const message = error instanceof Error ? error.message : 'Internal server error';
        return respondError(500, message, 'internal_error');
    }
}

export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ agentId: string }> }
) {
    try {
        const { agentId } = await params;
        const providedApiKey = extractCencoriApiKeyFromHeaders(req.headers);
        const adminClient = createAdminClient();
        let gatewayCtx: GatewayContext | null = null;
        let userId: string | null = null;

        if (providedApiKey) {
            const validation = await validateGatewayRequest(req);
            if (!validation.success) return validation.response;
            if (validation.context.keyType !== 'secret') {
                return respondError(403, 'Agent management requires a secret API key', 'secret_key_required');
            }
            gatewayCtx = validation.context;
        } else {
            const authHeader = req.headers.get('Authorization');
            if (!authHeader) return respondError(401, 'Missing API key or Authorization header', 'unauthorized');
            const userClient = createClient(supabaseUrl, supabaseAnonKey, {
                global: { headers: { Authorization: authHeader } },
            });
            const { data: { user }, error: authError } = await getAuthUser(userClient);
            if (authError || !user) return respondError(401, 'Unauthorized', 'unauthorized');
            userId = user.id;
        }

        const access = await resolveProjectForAgent(adminClient, agentId, userId, gatewayCtx, 'manage');
        if (access instanceof NextResponse) return access;

        const body = await req.json() as {
            name?: string;
            description?: string;
            is_active?: boolean;
            shadow_mode?: boolean;
            config?: {
                model?: string;
                system_prompt?: string;
                tools?: string[];
                temperature?: number;
                /** Answer with UI: stored as 'render_ui' in tools. */
                widgets?: boolean;
                /** Per-tool rules (auto, required, deny) for this agent's sessions; null clears them. */
                approval_policy?: Record<string, unknown> | null;
            };
        };

        if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) {
            return respondError(400, 'name must be a non-empty string', 'invalid_name');
        }
        if (body.description !== undefined && typeof body.description !== 'string') {
            return respondError(400, 'description must be a string', 'invalid_description');
        }
        if (body.is_active !== undefined && typeof body.is_active !== 'boolean') {
            return respondError(400, 'is_active must be a boolean', 'invalid_is_active');
        }
        if (body.shadow_mode !== undefined && typeof body.shadow_mode !== 'boolean') {
            return respondError(400, 'shadow_mode must be a boolean', 'invalid_shadow_mode');
        }
        if (body.config) {
            if (body.config.model !== undefined && (typeof body.config.model !== 'string' || !body.config.model.trim())) {
                return respondError(400, 'config.model must be a non-empty string', 'invalid_model');
            }
            if (body.config.system_prompt !== undefined && typeof body.config.system_prompt !== 'string') {
                return respondError(400, 'config.system_prompt must be a string', 'invalid_system_prompt');
            }
            if (body.config.tools !== undefined && (
                !Array.isArray(body.config.tools)
                || body.config.tools.some(tool => typeof tool !== 'string')
            )) {
                return respondError(400, 'config.tools must be an array of strings', 'invalid_tools');
            }
            if (body.config.widgets !== undefined && typeof body.config.widgets !== 'boolean') {
                return respondError(400, 'config.widgets must be a boolean', 'invalid_widgets');
            }
            if (body.config.temperature !== undefined && (
                typeof body.config.temperature !== 'number'
                || !Number.isFinite(body.config.temperature)
                || body.config.temperature < 0
                || body.config.temperature > 2
            )) {
                return respondError(400, 'config.temperature must be between 0 and 2', 'invalid_temperature');
            }
            if (body.config.approval_policy !== undefined) {
                const { validateApprovalPolicy } = await import('@/lib/embedded/approval-policy');
                const checked = validateApprovalPolicy(body.config.approval_policy);
                if (!checked.ok) return respondError(400, `config.${checked.message}`, 'invalid_approval_policy');
            }
        }

        const agentUpdate: Record<string, unknown> = {};
        if (body.name !== undefined) agentUpdate.name = body.name.trim();
        if (body.description !== undefined) agentUpdate.description = body.description?.trim() || null;
        if (body.is_active !== undefined) agentUpdate.is_active = body.is_active;
        if (body.shadow_mode !== undefined) agentUpdate.shadow_mode = body.shadow_mode;

        if (Object.keys(agentUpdate).length > 0) {
            const { error: updateError } = await adminClient
                .from('agents')
                .update(agentUpdate)
                .eq('id', agentId);

            if (updateError) {
                console.error('[Agents API] Failed to update agent:', updateError);
                return respondError(500, 'Failed to update agent', 'update_failed');
            }
        }

        if (body.config) {
            const { model, system_prompt, tools, temperature, widgets, approval_policy } = body.config;
            const configUpdate: Record<string, unknown> = {};
            if (model !== undefined) configUpdate.model = model;
            if (system_prompt !== undefined) configUpdate.system_prompt = system_prompt;
            if (tools !== undefined || widgets !== undefined) {
                // Keep the other setting as it is when only one of them changes.
                const { data: current } = await adminClient.from('agent_configs').select('tools').eq('agent_id', agentId).maybeSingle();
                const stored = presentAgentTools((current?.tools as string[] | null) ?? []);
                configUpdate.tools = withWidgets(tools ?? stored.tools, widgets ?? stored.widgets);
            }
            if (temperature !== undefined) configUpdate.temperature = temperature;
            if (approval_policy !== undefined) configUpdate.approval_policy = approval_policy;

            if (Object.keys(configUpdate).length > 0) {
                const { error: configError } = await adminClient
                    .from('agent_configs')
                    .update(configUpdate)
                    .eq('agent_id', agentId);

                if (configError) {
                    console.error('[Agents API] Failed to update agent config:', configError);
                    return respondError(500, 'Failed to update agent configuration', 'config_update_failed');
                }
            }
        }

        if (Object.keys(agentUpdate).length > 0 || body.config) {
            await invalidateAgentConfig(agentId);
        }

        const { data: agent } = await adminClient
            .from('agents')
            .select('id, name, description, is_active, shadow_mode, created_at, updated_at')
            .eq('id', agentId)
            .single();

        const { data: agentConfig } = await adminClient
            .from('agent_configs')
            .select('model, system_prompt, tools, temperature, approval_policy')
            .eq('agent_id', agentId)
            .single();

        return respondOk({
            id: agent!.id,
            name: agent!.name,
            description: agent!.description,
            is_active: agent!.is_active,
            shadow_mode: agent!.shadow_mode,
            created_at: agent!.created_at,
            updated_at: agent!.updated_at,
            config: {
                model: agentConfig?.model ?? null,
                system_prompt: agentConfig?.system_prompt ?? null,
                ...presentAgentTools(agentConfig?.tools as string[] | null),
                temperature: agentConfig?.temperature ?? null,
                approval_policy: (agentConfig as { approval_policy?: unknown } | null)?.approval_policy ?? null,
            },
        });
    } catch (error: unknown) {
        console.error('[Agents API] Error:', error);
        const message = error instanceof Error ? error.message : 'Internal server error';
        return respondError(500, message, 'internal_error');
    }
}

export async function DELETE(
    req: NextRequest,
    { params }: { params: Promise<{ agentId: string }> }
) {
    try {
        const { agentId } = await params;
        const providedApiKey = extractCencoriApiKeyFromHeaders(req.headers);
        const adminClient = createAdminClient();
        let gatewayCtx: GatewayContext | null = null;
        let userId: string | null = null;

        if (providedApiKey) {
            const validation = await validateGatewayRequest(req);
            if (!validation.success) return validation.response;
            if (validation.context.keyType !== 'secret') {
                return respondError(403, 'Agent management requires a secret API key', 'secret_key_required');
            }
            gatewayCtx = validation.context;
        } else {
            const authHeader = req.headers.get('Authorization');
            if (!authHeader) return respondError(401, 'Missing API key or Authorization header', 'unauthorized');
            const userClient = createClient(supabaseUrl, supabaseAnonKey, {
                global: { headers: { Authorization: authHeader } },
            });
            const { data: { user }, error: authError } = await getAuthUser(userClient);
            if (authError || !user) return respondError(401, 'Unauthorized', 'unauthorized');
            userId = user.id;
        }

        const access = await resolveProjectForAgent(adminClient, agentId, userId, gatewayCtx, 'manage');
        if (access instanceof NextResponse) return access;

        const { error: deleteError } = await adminClient
            .from('agents')
            .delete()
            .eq('id', agentId);

        if (deleteError) {
            console.error('[Agents API] Failed to delete agent:', deleteError);
            return respondError(500, 'Failed to delete agent', 'delete_failed');
        }

        await invalidateAgentConfig(agentId);

        const res = new NextResponse(null, { status: 204 });
        res.headers.set('X-Request-Id', crypto.randomUUID());
        return res;
    } catch (error: unknown) {
        console.error('[Agents API] Error:', error);
        const message = error instanceof Error ? error.message : 'Internal server error';
        return respondError(500, message, 'internal_error');
    }
}
