-- The Tensor API, continued (lib/tensor-api.ts): the partner's own id for a project, custom
-- domains, what each turn and each project's disk cost, and a way to charge an account for
-- something that is not a turn (a project's disk while it sleeps).
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

-- The partner's own name for whoever a project is for (their user or customer id), to group usage by.
alter table public.tensor_cloud_tasks add column if not exists api_external_id text;
create index if not exists tensor_cloud_tasks_api_external_idx
  on public.tensor_cloud_tasks (user_id, api_external_id) where api_external_id is not null;

-- The usage reservation's key, kept after the turn ends (turn_key is cleared then), so what the
-- turn cost can be read later: usage that arrives after a turn still counts toward it.
alter table public.tensor_cloud_background_turns add column if not exists usage_key text;
create index if not exists tensor_cloud_background_turns_usage_idx
  on public.tensor_cloud_background_turns (user_id, created_at) where api_key_id is not null;

-- A project's own domains (www.theirbakery.com): pending until its DNS points at us, then given to
-- the gateway, which serves the project's site there and gets its certificate on the first visit.
create table if not exists public.tensor_api_domains (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tensor_cloud_tasks(id) on delete cascade,
  user_id uuid not null,
  domain text not null unique,
  status text not null default 'pending' check (status in ('pending', 'active')),
  error text,
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  verified_at timestamptz
);
create index if not exists tensor_api_domains_task_idx on public.tensor_api_domains (task_id);
alter table public.tensor_api_domains enable row level security;

-- ── A charge that is not a turn ──────────────────────────────────────────
-- Added to the account's current allowance period, as a turn's model calls are, so it comes out of
-- the allowance and then credits. Idempotent by p_request_id. Returns false for an unknown account.
create or replace function public.tensor_record_account_charge(
  p_user_id uuid,
  p_request_id text,
  p_cost_microusd bigint,
  p_metadata jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.basecode_billing_accounts%rowtype;
  v_plan public.basecode_plans%rowtype;
  v_allowance record;
  v_period public.basecode_usage_periods%rowtype;
  v_inserted bigint;
begin
  if p_user_id is null or nullif(trim(p_request_id), '') is null or p_cost_microusd < 0 then
    return false;
  end if;
  select * into v_account from public.basecode_billing_accounts where user_id = p_user_id for update;
  if not found then return false; end if;
  if exists (select 1 from public.basecode_usage_events where gateway_request_id = left(trim(p_request_id), 200)) then
    return true;
  end if;

  select * into v_allowance from public.basecode_allowance_period(v_account.id);
  select * into v_plan from public.basecode_plans where code = v_allowance.plan_code and enabled;
  if not found then return false; end if;

  insert into public.basecode_usage_periods(
    account_id, plan_code, starts_at, ends_at, request_limit, budget_microusd
  ) values (
    v_account.id, v_plan.code, v_allowance.starts_at, v_allowance.ends_at, null, v_allowance.budget_microusd
  )
  on conflict (account_id, plan_code, starts_at) do update set
    budget_microusd = excluded.budget_microusd,
    ends_at = excluded.ends_at,
    updated_at = now()
  returning * into v_period;

  insert into public.basecode_usage_events(
    account_id, usage_period_id, reservation_id, kind, cost_delta_microusd, gateway_request_id, metadata
  ) values (
    v_account.id, v_period.id, null, 'gateway_usage', p_cost_microusd, left(trim(p_request_id), 200), coalesce(p_metadata, '{}'::jsonb)
  )
  on conflict (gateway_request_id) where gateway_request_id is not null do nothing
  returning id into v_inserted;
  if v_inserted is null then return true; end if;

  update public.basecode_usage_periods
  set cost_used_microusd = cost_used_microusd + p_cost_microusd
  where id = v_period.id;
  return true;
end;
$$;

-- ── What the API cost, by project and key ────────────────────────────────
-- Turns: every usage event of the turn's reservation (model calls, connected apps), late ones too.
-- Disk: the daily charges for a project's disk (tensor_record_account_charge, metadata.task_id).
create or replace function public.tensor_api_usage(p_user_id uuid, p_from timestamptz, p_to timestamptz)
returns table (task_id uuid, api_key_id uuid, kind text, units bigint, cost_microusd bigint)
language sql
stable
security definer
set search_path = public
as $$
  with account as (
    select id from public.basecode_billing_accounts where user_id = p_user_id
  ),
  turns as (
    select t.task_id, t.api_key_id, t.usage_key
    from public.tensor_cloud_background_turns t
    where t.user_id = p_user_id and t.api_key_id is not null and t.usage_key is not null
      and t.created_at >= p_from and t.created_at < p_to
  ),
  turn_costs as (
    select turns.task_id, turns.api_key_id, 'turns'::text as kind, count(distinct r.id)::bigint as units,
      coalesce(sum(e.cost_delta_microusd), 0)::bigint as cost_microusd
    from turns
    join public.basecode_turn_reservations r
      on r.client_turn_key::text = turns.usage_key and r.account_id = (select id from account)
    left join public.basecode_usage_events e on e.reservation_id = r.id
    group by turns.task_id, turns.api_key_id
  ),
  disk_costs as (
    select (e.metadata->>'task_id')::uuid as task_id, task.api_key_id, 'disk'::text as kind,
      count(*)::bigint as units, sum(e.cost_delta_microusd)::bigint as cost_microusd
    from public.basecode_usage_events e
    join public.tensor_cloud_tasks task on task.id = (e.metadata->>'task_id')::uuid
    where e.account_id = (select id from account)
      and e.metadata->>'kind' = 'api_disk'
      and e.created_at >= p_from and e.created_at < p_to
    group by 1, 2
  )
  select * from turn_costs
  union all
  select * from disk_costs;
$$;

do $$ begin
  revoke all on function public.tensor_record_account_charge(uuid, text, bigint, jsonb) from public;
  revoke all on function public.tensor_api_usage(uuid, timestamptz, timestamptz) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.tensor_record_account_charge(uuid, text, bigint, jsonb) from anon, authenticated;
    revoke all on function public.tensor_api_usage(uuid, timestamptz, timestamptz) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tensor_record_account_charge(uuid, text, bigint, jsonb) to service_role;
    grant execute on function public.tensor_api_usage(uuid, timestamptz, timestamptz) to service_role;
  end if;
end $$;
