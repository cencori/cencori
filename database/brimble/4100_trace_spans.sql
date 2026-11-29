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
-- Retention walks spans oldest first.
create index if not exists trace_spans_start_idx on public.trace_spans (start_time);

-- Reached only by the server, with the service role.
alter table public.trace_spans enable row level security;
revoke all on table public.trace_spans from anon, authenticated;
grant all on table public.trace_spans to service_role;

-- Retention (/api/cron/trace-retention): delete up to p_limit spans older than their organization's
-- plan keeps, oldest first, and say how many went. p_days maps a plan to days kept, e.g.
-- {"free":7,"pro":30,"team":90,"enterprise":null}; null keeps everything, and a plan missing from
-- it is kept like free. The days come from lib/entitlements.ts (LOG_RETENTION_RANGE), so the
-- dashboard's history depth and what is deleted cannot drift apart.
create or replace function public.purge_trace_spans(p_days jsonb, p_limit integer default 5000)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    oldest_cutoff timestamptz;
    removed integer;
begin
    -- Nothing younger than the shortest retention can go: start the scan there.
    select now() - make_interval(days => min(value::text::integer))
      into oldest_cutoff
      from jsonb_each(p_days)
     where jsonb_typeof(value) = 'number';
    if oldest_cutoff is null then
        return 0;
    end if;

    with doomed as (
        select s.id
          from public.trace_spans s
          join public.projects p on p.id = s.project_id
          join public.organizations o on o.id = p.organization_id
         where s.start_time < oldest_cutoff
           and s.start_time < now() - make_interval(days => (
                case when p_days ? coalesce(o.subscription_tier, 'free')
                     then p_days->>coalesce(o.subscription_tier, 'free')
                     else p_days->>'free' end
               )::integer)
         order by s.start_time
         limit greatest(1, least(p_limit, 50000))
    )
    delete from public.trace_spans t using doomed where t.id = doomed.id;
    get diagnostics removed = row_count;
    return removed;
end;
$$;

revoke all on function public.purge_trace_spans(jsonb, integer) from public;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on function public.purge_trace_spans(jsonb, integer) from anon, authenticated;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        grant execute on function public.purge_trace_spans(jsonb, integer) to service_role;
    end if;
end $$;

comment on table public.trace_spans is 'OpenTelemetry spans a project sent to /v1/traces, with their AI fields pulled out (lib/traces).';
