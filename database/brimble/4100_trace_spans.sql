-- Spans sent to Cencori with OpenTelemetry (POST /v1/traces, lib/traces/*): the traces of apps
-- that call models directly or through any framework (OpenAI SDK, LangChain, Vercel AI SDK, ...),
-- whether or not those calls go through the gateway.
--
-- Kept apart from ai_requests, which is the gateway's billing record. A span here is something a
-- customer reported about their own app; it is never billed and never trusted as identity.
-- The AI fields every view needs (type, model, tokens, cost, user, session, input, output) are
-- pulled out of the span's attributes at ingest, so the console never parses attributes to list.
--
-- A new table, so its indexes build on nothing and hold no lock on anything in use.

create table if not exists public.trace_spans (
    id uuid primary key default gen_random_uuid(),
    project_id uuid not null references public.projects (id) on delete cascade,
    api_key_id uuid references public.api_keys (id) on delete set null,
    trace_id text not null,
    span_id text not null,
    parent_span_id text,
    name text not null,
    -- OpenTelemetry SpanKind: 0 unspecified, 1 internal, 2 server, 3 client, 4 producer, 5 consumer.
    kind smallint not null default 0,
    -- llm, embedding, tool, agent, chain, retriever, reranker, guardrail, other (lib/traces/genai.ts).
    span_type text not null default 'other',
    start_time timestamptz not null,
    end_time timestamptz,
    duration_ms double precision,
    -- OpenTelemetry StatusCode: 0 unset, 1 ok, 2 error.
    status_code smallint not null default 0,
    status_message text,
    service_name text,
    scope_name text,
    model text,
    provider text,
    input_tokens integer,
    output_tokens integer,
    -- Estimated from model_pricing at ingest; null when the model has no price there.
    cost_usd numeric(14, 8),
    end_user_id text,
    session_id text,
    agent_name text,
    tool_name text,
    input text,
    output text,
    attributes jsonb not null default '{}'::jsonb,
    resource jsonb not null default '{}'::jsonb,
    events jsonb not null default '[]'::jsonb,
    received_at timestamptz not null default now(),
    -- Exporters retry; a resent span is the same span.
    unique (project_id, trace_id, span_id)
);

create index if not exists trace_spans_project_start_idx on public.trace_spans (project_id, start_time desc);
create index if not exists trace_spans_project_trace_idx on public.trace_spans (project_id, trace_id);
create index if not exists trace_spans_project_user_idx on public.trace_spans (project_id, end_user_id, start_time desc) where end_user_id is not null;
create index if not exists trace_spans_project_session_idx on public.trace_spans (project_id, session_id) where session_id is not null;

-- Reached only by the server, with the service role.
alter table public.trace_spans enable row level security;
revoke all on table public.trace_spans from anon, authenticated;
grant all on table public.trace_spans to service_role;

comment on table public.trace_spans is 'OpenTelemetry spans a project sent to /v1/traces, with their AI fields pulled out (lib/traces).';
