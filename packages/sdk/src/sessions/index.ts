import type { CencoriConfig } from '../types';


/** The injection verdict on one tool result you sent back. */
export interface ToolResultSafety {
    action_id: string;
    flagged: boolean;
    /** 0–1; flagged at 0.7 or above. */
    injection_risk: number;
    patterns: string[];
}

export interface Session {
    id: string;
    status: 'active' | 'paused' | 'completed' | 'failed';
    turn_count: number;
    created_at: string;
    updated_at: string;
    agent_id: string | null;
    tenant_id: string | null;
    external_user_id: string | null;
    installation_id: string | null;
    metadata: Record<string, unknown>;
    total_cost: number;
}

export interface SessionEvent {
    id: string;
    session_id: string;
    turn_number: number;
    sequence: number;
    event_type: string;
    payload: Record<string, unknown>;
    created_at: string;
}

export interface CreateSessionParams {
    agent_id?: string;
    tenant_id?: string;
    external_user_id?: string;
    installation_id?: string;
    metadata?: Record<string, unknown>;
}

export interface TurnParams {
    input: string | Array<Record<string, unknown>>;
    tools?: Array<Record<string, unknown>>;
    instructions?: string;
    agent_id?: string;
    model?: string;
    temperature?: number;
    max_output_tokens?: number;
    tool_choice?: 'auto' | 'none' | 'required' | { type: 'function'; name: string };
    response_format?: Record<string, unknown>;
    user?: string;
    pause_on_tool_calls?: boolean;
    /** How long a reasoning model thinks before answering. Ignored by models that don't reason; an installed agent's own setting wins. */
    reasoning_effort?: 'none' | 'low' | 'medium' | 'high';
}

export interface ApproveRejectParams {
    action_id: string;
    tool_results?: Array<{ action_id: string; output: string }>;
}

export interface PaginatedResponse<T> {
    data: T[];
    pagination: {
        page: number;
        limit: number;
        total: number;
        total_pages: number;
    };
}

export interface SessionListParams {
    page?: number;
    limit?: number;
    status?: 'active' | 'paused' | 'completed' | 'failed';
    agent_id?: string;
    tenant_id?: string;
}

export class SessionsNamespace {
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

    async create(params?: CreateSessionParams): Promise<Session> {
        return this.request<Session>('POST', '/v1/sessions', params || {});
    }

    async list(params?: SessionListParams): Promise<PaginatedResponse<Session>> {
        const searchParams = new URLSearchParams();
        if (params?.page) searchParams.set('page', String(params.page));
        if (params?.limit) searchParams.set('limit', String(params.limit));
        if (params?.status) searchParams.set('status', params.status);
        if (params?.agent_id) searchParams.set('agent_id', params.agent_id);
        if (params?.tenant_id) searchParams.set('tenant_id', params.tenant_id);
        const qs = searchParams.toString();
        return this.request<PaginatedResponse<Session>>('GET', `/v1/sessions${qs ? `?${qs}` : ''}`);
    }

    async get(sessionId: string): Promise<Session> {
        return this.request<Session>('GET', `/v1/sessions/${sessionId}`);
    }

    async delete(sessionId: string): Promise<{ id: string; deleted: boolean }> {
        return this.request<{ id: string; deleted: boolean }>('DELETE', `/v1/sessions/${sessionId}`);
    }

    async submitTurn(sessionId: string, params: TurnParams): Promise<Response> {
        const url = `${this.config.baseUrl}/v1/sessions/${sessionId}/turns`;
        return fetch(url, {
            method: 'POST',
            headers: {
                'CENCORI_API_KEY': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify(params),
        });
    }

    async submitTurnStream(sessionId: string, params: TurnParams): Promise<ReadableStream<Uint8Array> | null> {
        const response = await this.submitTurn(sessionId, params);
        if (!response.ok) {
            const err = await response.json().catch(() => ({ error: 'Unknown error' }));
            throw new Error(`Cencori API error: ${err.error?.message || response.statusText}`);
        }
        return response.body;
    }

    async getEvents(
        sessionId: string,
        params?: { page?: number; limit?: number; turn_number?: number },
    ): Promise<PaginatedResponse<SessionEvent>> {
        const searchParams = new URLSearchParams();
        if (params?.page) searchParams.set('page', String(params.page));
        if (params?.limit) searchParams.set('limit', String(params.limit));
        if (params?.turn_number) searchParams.set('turn_number', String(params.turn_number));
        const qs = searchParams.toString();
        return this.request<PaginatedResponse<SessionEvent>>('GET', `/v1/sessions/${sessionId}/events${qs ? `?${qs}` : ''}`);
    }

    async approve(sessionId: string, params: ApproveRejectParams): Promise<Response> {
        const url = `${this.config.baseUrl}/v1/sessions/${sessionId}/approve`;
        return fetch(url, {
            method: 'POST',
            headers: {
                'CENCORI_API_KEY': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify(params),
        });
    }

    async approveStream(sessionId: string, params: ApproveRejectParams): Promise<ReadableStream<Uint8Array> | null> {
        const response = await this.approve(sessionId, params);
        if (!response.ok) {
            const err = await response.json().catch(() => ({ error: 'Unknown error' }));
            throw new Error(`Cencori API error: ${err.error?.message || response.statusText}`);
        }
        return response.body;
    }

    /**
     * Like approveStream, plus the injection verdict on each tool result you
     * sent (the X-Cencori-Tool-Results header). A flagged result still reaches
     * the agent, fenced off as data; this is for logging or review.
     *
     * @example
     * const { stream, tool_results } = await cencori.sessions.approveStreamWithSafety(id, { action_id, tool_results: [{ action_id, output }] });
     * for (const r of tool_results) if (r.flagged) console.warn('suspicious tool result', r.action_id, r.patterns);
     */
    async approveStreamWithSafety(sessionId: string, params: ApproveRejectParams): Promise<{ stream: ReadableStream<Uint8Array> | null; tool_results: ToolResultSafety[] }> {
        const response = await this.approve(sessionId, params);
        if (!response.ok) {
            const err = await response.json().catch(() => ({ error: 'Unknown error' }));
            throw new Error(`Cencori API error: ${err.error?.message || response.statusText}`);
        }
        let toolResults: ToolResultSafety[] = [];
        try {
            const header = response.headers.get('x-cencori-tool-results');
            if (header) toolResults = JSON.parse(header) as ToolResultSafety[];
        } catch { /* no verdicts */ }
        return { stream: response.body, tool_results: toolResults };
    }

    async reject(sessionId: string, params: ApproveRejectParams & { reason?: string }): Promise<{ id: string; action_id: string; resolution: string; status: string }> {
        return this.request('POST', `/v1/sessions/${sessionId}/reject`, { ...params, respond: false });
    }

    /**
     * Say no to the paused call and stream the agent's answer to it, like
     * approveStream. `reason` (the person's words) is passed to the agent.
     */
    async rejectStream(sessionId: string, params: { action_id: string; reason?: string }): Promise<ReadableStream<Uint8Array> | null> {
        const url = `${this.config.baseUrl}/v1/sessions/${sessionId}/reject`;
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'CENCORI_API_KEY': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: JSON.stringify({ ...params, respond: true }),
        });
        if (!response.ok) {
            const err = await response.json().catch(() => ({ error: 'Unknown error' }));
            throw new Error(`Cencori API error: ${err.error?.message || err.reply_error?.error?.message || response.statusText}`);
        }
        return response.body;
    }
}
