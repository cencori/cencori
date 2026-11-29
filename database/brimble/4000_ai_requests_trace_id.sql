-- Gateway traces (lib/gateway/request-tags.ts). A caller groups its model calls into a trace by
-- sending X-Cencori-Trace-Id; the gateway keeps it on each call's row, and Observability → Traces
-- lists the traces next to agent sessions.
--
-- A trace is not a session: sessions are the Sessions API's own state, which a gateway caller
-- must not be able to create or reach. So the id is a plain caller-chosen label on ai_requests,
-- and a trace is whatever rows share it within a project.
--
-- Adding a nullable column with no default only touches the catalog. There is no index here: built
-- inside this file's transaction it would hold back every gateway log insert while it scanned the
-- table. The trace queries are bounded by project and time and ride idx_ai_requests_project_created_at.
-- If a project's traces get slow, build this by hand, outside a transaction:
--   create index concurrently if not exists idx_ai_requests_project_trace
--     on public.ai_requests (project_id, trace_id, created_at desc) where trace_id is not null;

alter table public.ai_requests add column if not exists trace_id text;

-- One project's traces, newest activity first, as one jsonb array (no PostgREST row cap).
-- p_statuses filters on how the trace ended: 'completed' or 'failed' (its last call failed).
-- p_search matches a trace id or end user exactly, or a trace name in part.
create or replace function public.gateway_traces(
    p_project_id uuid,
    p_since timestamptz,
    p_search text default null,
    p_statuses text[] default null,
    p_limit integer default 50
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    with calls as (
        select id, trace_id, created_at, status, model, end_user_id, cost_usd, metadata, request_payload
        from public.ai_requests
        where project_id = p_project_id
          and trace_id is not null
          and (p_since is null or created_at >= p_since)
    ),
    traces as (
        select
            trace_id,
            min(created_at) as started_at,
            max(created_at) as updated_at,
            count(*) as requests,
            coalesce(sum(cost_usd), 0) as cost_usd,
            count(*) filter (where status in ('error', 'blocked', 'blocked_output', 'filtered', 'rate_limited')) as failed_requests,
            (array_agg(status order by created_at desc))[1] as last_status,
            (array_agg(id order by created_at asc))[1] as first_id,
            max(end_user_id) as end_user_id,
            max(metadata->>'trace_name') as trace_name,
            (array_agg(model order by created_at desc))[1] as model
        from calls
        group by trace_id
    ),
    picked as (
        select *,
            case when last_status in ('error', 'blocked', 'blocked_output', 'filtered', 'rate_limited') then 'failed' else 'completed' end as trace_status
        from traces
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'trace_id', p.trace_id,
        'started_at', p.started_at,
        'updated_at', p.updated_at,
        'requests', p.requests,
        'cost_usd', p.cost_usd,
        'failed_requests', p.failed_requests,
        'status', p.trace_status,
        'end_user_id', p.end_user_id,
        'trace_name', p.trace_name,
        'model', p.model,
        'preview', left(preview.text, 300)
    ) order by p.updated_at desc), '[]'::jsonb)
    from (
        select * from picked
        where (p_statuses is null or trace_status = any (p_statuses))
          and (
              p_search is null or p_search = ''
              or trace_id = p_search
              or end_user_id = p_search
              or trace_name ilike '%' || replace(replace(p_search, '%', '\%'), '_', '\_') || '%'
          )
        order by updated_at desc
        limit greatest(1, least(p_limit, 1000))
    ) p
    left join lateral (
        -- The first thing the user said: the first user message of the trace's first call
        -- (chat completions), or its input (responses).
        select coalesce(
            (
                select case jsonb_typeof(m->'content')
                    when 'string' then m->>'content'
                    when 'array' then (
                        select string_agg(part->>'text', ' ')
                        from jsonb_array_elements(m->'content') part
                        where part->>'type' in ('text', 'input_text')
                    )
                end
                from public.ai_requests first_call,
                     jsonb_array_elements(case when jsonb_typeof(first_call.request_payload->'messages') = 'array'
                                               then first_call.request_payload->'messages' else '[]'::jsonb end) m
                where first_call.id = p.first_id and m->>'role' = 'user'
                limit 1
            ),
            (
                select case when jsonb_typeof(first_call.request_payload->'input') = 'string'
                            then first_call.request_payload->>'input' end
                from public.ai_requests first_call
                where first_call.id = p.first_id
            )
        ) as text
    ) preview on true;
$$;

revoke all on function public.gateway_traces(uuid, timestamptz, text, text[], integer) from public;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on function public.gateway_traces(uuid, timestamptz, text, text[], integer) from anon, authenticated;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        grant execute on function public.gateway_traces(uuid, timestamptz, text, text[], integer) to service_role;
    end if;
end $$;

-- One gateway trace's calls, oldest first, each with what the user last said and what came back
-- as text. The payloads stay here: a chat resends its whole history on every call, so the raw
-- rows of one long conversation run to megabytes.
create or replace function public.gateway_trace_calls(
    p_project_id uuid,
    p_trace_id text,
    p_since timestamptz,
    p_limit integer default 500
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id,
        'created_at', c.created_at,
        'status', c.status,
        'model', c.model,
        'provider', c.provider,
        'endpoint', c.endpoint,
        'prompt_tokens', c.prompt_tokens,
        'completion_tokens', c.completion_tokens,
        'cost_usd', c.cost_usd,
        'latency_ms', c.latency_ms,
        'end_user_id', c.end_user_id,
        'error_message', c.error_message,
        'tags', c.metadata->'tags',
        'attributes', c.metadata->'attributes',
        'trace_name', c.metadata->>'trace_name',
        'input', left(coalesce(
            (
                select case jsonb_typeof(m.value->'content')
                    when 'string' then m.value->>'content'
                    when 'array' then (
                        select string_agg(part->>'text', ' ')
                        from jsonb_array_elements(m.value->'content') part
                        where part->>'type' in ('text', 'input_text')
                    )
                end
                from jsonb_array_elements(case when jsonb_typeof(c.request_payload->'messages') = 'array'
                                               then c.request_payload->'messages' else '[]'::jsonb end)
                     with ordinality m(value, n)
                where m.value->>'role' = 'user'
                order by m.n desc
                limit 1
            ),
            case when jsonb_typeof(c.request_payload->'input') = 'string' then c.request_payload->>'input' end
        ), 2000),
        'output', left(coalesce(
            case when jsonb_typeof(c.response_payload) = 'string' then c.response_payload #>> '{}' end,
            c.response_payload->'choices'->0->'message'->>'content',
            c.response_payload->>'output_text',
            case when jsonb_typeof(c.response_payload->'content') = 'string' then c.response_payload->>'content' end,
            c.response_payload->>'text'
        ), 2000)
    ) order by c.created_at asc), '[]'::jsonb)
    from (
        select *
        from public.ai_requests
        where project_id = p_project_id
          and trace_id = p_trace_id
          and (p_since is null or created_at >= p_since)
        order by created_at asc
        limit greatest(1, least(p_limit, 1000))
    ) c;
$$;

revoke all on function public.gateway_trace_calls(uuid, text, timestamptz, integer) from public;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on function public.gateway_trace_calls(uuid, text, timestamptz, integer) from anon, authenticated;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        grant execute on function public.gateway_trace_calls(uuid, text, timestamptz, integer) to service_role;
    end if;
end $$;
