import type { CencoriConfig } from '../types';

export interface AgentConfig {
    model: string;
    system_prompt: string | null;
    tools: string[];
    temperature: number | null;
    /** Per-tool approval rules for this agent's sessions (see UpdateAgentParams). */
    approval_policy?: { default?: 'auto' | 'required' | 'deny'; tools?: Record<string, 'auto' | 'required' | 'deny'> } | null;
}

export interface Agent {
    id: string;
    name: string;
    description: string | null;
    is_active: boolean;
    shadow_mode: boolean;
    created_at: string;
    updated_at?: string;
    config: AgentConfig;
}

export interface AgentListItem {
    id: string;
    name: string;
    description: string | null;
    is_active: boolean;
    shadow_mode: boolean;
    created_at: string;
}

export interface CreateAgentParams {
    name: string;
    description?: string;
    config?: {
        model?: string;
        system_prompt?: string;
        tools?: string[];
        temperature?: number;
    };
}

export interface UpdateAgentParams {
    name?: string;
    description?: string;
    is_active?: boolean;
    shadow_mode?: boolean;
    config?: {
        model?: string;
        system_prompt?: string;
        tools?: string[];
        temperature?: number;
        /**
         * Per-tool rules for this agent's sessions, null to clear:
         * `{ default?: 'auto' | 'required' | 'deny', tools?: { send_email: 'required', 'search_*': 'auto' } }`.
         * `required` pauses for a person's approval on every call.
         */
        approval_policy?: { default?: 'auto' | 'required' | 'deny'; tools?: Record<string, 'auto' | 'required' | 'deny'> } | null;
    };
}

export interface AgentKey {
    id: string;
    name: string;
    key_prefix: string;
    full_key?: string;
    environment: string;
    key_type: string;
    agent_id: string;
    created_at: string;
}

export interface CreateAgentKeyParams {
    name?: string;
    environment?: 'production' | 'test';
    key_type?: 'secret' | 'publishable';
    allowed_domains?: string[];
}

export class AgentsNamespace {
    private config: Required<CencoriConfig>;

    constructor(config: Required<CencoriConfig>) {
        this.config = config;
    }

    private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        const response = await fetch(`${this.config.baseUrl}${path}`, {
            method,
            headers: {
                'CENCORI_API_KEY': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: body ? JSON.stringify(body) : undefined,
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' })) as { error?: { message?: string } };
            throw new Error(`Cencori API error: ${errorData.error?.message || response.statusText}`);
        }

        if (response.status === 204) return undefined as T;
        return response.json() as Promise<T>;
    }

    async create(params: CreateAgentParams): Promise<Agent> {
        return this.request<Agent>('POST', '/v1/agents', params);
    }

    async list(): Promise<{ data: AgentListItem[] }> {
        return this.request<{ data: AgentListItem[] }>('GET', '/v1/agents');
    }

    async get(agentId: string): Promise<Agent> {
        return this.request<Agent>('GET', `/v1/agents/${agentId}`);
    }

    async updateConfig(agentId: string, params: UpdateAgentParams): Promise<Agent> {
        return this.request<Agent>('PATCH', `/v1/agents/${agentId}`, params);
    }

    async delete(agentId: string): Promise<void> {
        return this.request<void>('DELETE', `/v1/agents/${agentId}`);
    }

    async createKey(agentId: string, params?: CreateAgentKeyParams): Promise<AgentKey> {
        return this.request<AgentKey>('POST', `/v1/agents/${agentId}/keys`, params || {});
    }

    /**
     * Run the agent on a schedule: a five-field cron in a time zone. Each run
     * gets `input` and works like any background run. A call to a tool that
     * needs approval, or to one of your own `tools`, sends `action.required`
     * and the run waits (`requires_action`): approve it, or run your tool and
     * post its result with `actions.approve(id, { output })`, and the run
     * carries on. Runs start within about ten minutes.
     *
     * @example
     * await cencori.agents.createSchedule(agentId, {
     *   cron: '0 8 * * *', timezone: 'Africa/Lagos',
     *   external_user_id: user.id, input: { task: 'daily job hunt' }, max_retries: 2,
     *   tools: [{ name: 'search_jobs', description: 'Search our job board', parameters: { type: 'object', properties: { query: { type: 'string' } } } }],
     * });
     */
    async createSchedule(agentId: string, params: CreateAgentScheduleParams): Promise<AgentSchedule> {
        return this.request<AgentSchedule>('POST', `/v1/agents/${agentId}/schedules`, params);
    }

    /**
     * Newest first, up to `limit` (1–100, default 100) a page. Pass the
     * `next_cursor` you got back as `cursor` for the next page; it is null on the last.
     *
     * @example
     * let cursor: string | undefined;
     * do {
     *   const page = await cencori.agents.listSchedules(agentId, { cursor });
     *   for (const schedule of page.data) seen.add(schedule.external_user_id);
     *   cursor = page.next_cursor ?? undefined;
     * } while (cursor);
     */
    async listSchedules(agentId: string, params?: { external_user_id?: string; cursor?: string; limit?: number }): Promise<{ data: AgentSchedule[]; next_cursor: string | null }> {
        const search = new URLSearchParams();
        if (params?.external_user_id) search.set('external_user_id', params.external_user_id);
        if (params?.cursor) search.set('cursor', params.cursor);
        if (params?.limit) search.set('limit', String(params.limit));
        const query = search.toString();
        return this.request('GET', `/v1/agents/${agentId}/schedules${query ? `?${query}` : ''}`);
    }

    /** The schedule and its 20 most recent runs. */
    async getSchedule(agentId: string, scheduleId: string): Promise<AgentSchedule & { recent_runs: Array<{ id: string; status: string; error: string | null; created_at: string; completed_at: string | null }> }> {
        return this.request('GET', `/v1/agents/${agentId}/schedules/${scheduleId}`);
    }

    async updateSchedule(agentId: string, scheduleId: string, params: Partial<Omit<CreateAgentScheduleParams, 'tenant_id' | 'installation_id'>>): Promise<AgentSchedule> {
        return this.request<AgentSchedule>('PATCH', `/v1/agents/${agentId}/schedules/${scheduleId}`, params);
    }

    async deleteSchedule(agentId: string, scheduleId: string): Promise<{ id: string; deleted: boolean }> {
        return this.request('DELETE', `/v1/agents/${agentId}/schedules/${scheduleId}`);
    }
}

export interface CreateAgentScheduleParams {
    /** Five fields: minute hour day-of-month month day-of-week, e.g. "0 8 * * 1-5". */
    cron: string;
    /** IANA time zone the cron is read in. Default UTC. */
    timezone?: string;
    /** The run's input, up to 64 KiB. */
    input?: unknown;
    name?: string;
    metadata?: Record<string, unknown>;
    tenant_id?: string;
    installation_id?: string;
    external_user_id?: string;
    /** Tries after a failed run, about ten minutes apart (0-3). Default 0. */
    max_retries?: number;
    enabled?: boolean;
    /** Your own tools, run on your side. A call to one makes the run wait for its output. Up to 32; `null` on update clears them. */
    tools?: RunTool[] | null;
}

/** One of your own tools on a run: Cencori never runs it, you do, and post the result back. */
export interface RunTool {
    type?: 'function';
    /** Either put name/description/parameters here, or inside `function` (OpenAI shape). */
    name?: string;
    description?: string;
    /** JSON schema of the arguments. */
    parameters?: Record<string, unknown>;
    function?: { name: string; description?: string; parameters?: Record<string, unknown> };
}

export interface AgentSchedule {
    id: string;
    object: 'agent_schedule';
    agent_id: string;
    tenant_id: string | null;
    installation_id: string | null;
    external_user_id: string | null;
    name: string | null;
    cron: string;
    timezone: string;
    input: unknown;
    tools: RunTool[];
    metadata: Record<string, unknown>;
    enabled: boolean;
    max_retries: number;
    next_run_at: string | null;
    last_run_at: string | null;
    last_run_id: string | null;
    last_status: string | null;
    last_error: string | null;
    created_at: string;
    updated_at: string;
}
