-- One check on what Tensor may spend for someone: their plan's allowance for the period (a week's
-- share, plus any credits they bought), nothing else. Until now each answer and task also had a
-- ceiling of its own (five cents for a chat answer, the plan's task cap for a task) and a chat turn
-- was held only ten minutes: a long answer was stopped while they still had allowance, which is
-- the period's check alone to decide. The period's check (basecode_gateway_entitlement's
-- pass_budget_limit / trial_limit) still stops everything when the allowance and credits are spent.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create or replace function public.basecode_reserve_turn(
  p_user_id uuid,
  p_client_turn_key uuid,
  p_model text default null,
  p_kind text default 'task'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.basecode_billing_accounts%rowtype;
  v_plan public.basecode_plans%rowtype;
  v_period public.basecode_usage_periods%rowtype;
  v_existing public.basecode_turn_reservations%rowtype;
  v_reservation public.basecode_turn_reservations%rowtype;
  v_allowance record;
  v_used bigint;
  v_chat boolean := coalesce(p_kind, 'task') = 'chat';
begin
  if p_user_id is null or p_client_turn_key is null
    or coalesce(p_kind, 'task') not in ('task', 'chat') then
    raise exception 'invalid_basecode_reservation';
  end if;

  insert into public.basecode_billing_accounts(user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select * into v_account
  from public.basecode_billing_accounts
  where user_id = p_user_id
  for update;

  select * into v_existing
  from public.basecode_turn_reservations
  where account_id = v_account.id and client_turn_key = p_client_turn_key;

  if found then
    return jsonb_build_object(
      'allowed', v_existing.status in ('reserved', 'running'),
      'reservation_id', v_existing.id,
      'status', v_existing.status
    );
  end if;

  select * into v_allowance from public.basecode_allowance_period(v_account.id);
  select * into v_plan from public.basecode_plans where code = v_allowance.plan_code and enabled;
  if not found then
    raise exception 'basecode_plan_unavailable';
  end if;

  insert into public.basecode_usage_periods(
    account_id, plan_code, starts_at, ends_at, request_limit, budget_microusd
  ) values (
    v_account.id, v_plan.code, v_allowance.starts_at, v_allowance.ends_at,
    null, v_allowance.budget_microusd
  )
  on conflict (account_id, plan_code, starts_at) do update set
    request_limit = excluded.request_limit,
    budget_microusd = excluded.budget_microusd,
    ends_at = excluded.ends_at,
    updated_at = now()
  returning * into v_period;

  v_used := greatest(v_period.cost_used_microusd - v_period.cost_reset_microusd, 0);

  if v_period.budget_microusd is not null and v_used >= v_period.budget_microusd then
    return jsonb_build_object(
      'allowed', false,
      'reason', case when v_plan.code = 'free' then 'trial_limit' else 'pass_budget_limit' end,
      'plan', v_plan.code,
      'percentage_used', 100,
      'reset_at', v_period.ends_at
    );
  end if;

  if not v_chat then
    update public.basecode_usage_periods
    set requests_used = requests_used + 1
    where id = v_period.id
    returning * into v_period;
  end if;

  insert into public.basecode_turn_reservations(
    account_id, usage_period_id, client_turn_key, model,
    reserved_microusd, cost_cap_microusd, expires_at
  ) values (
    v_account.id, v_period.id, p_client_turn_key,
    nullif(left(coalesce(p_model, ''), 160), ''),
    0,
    -- No ceiling of its own: what one answer or task may spend is what the period has left.
    null,
    now() + interval '2 hours'
  ) returning * into v_reservation;

  if v_chat then
    insert into public.basecode_chat_reservations(reservation_id) values (v_reservation.id);
  end if;

  insert into public.basecode_usage_events(
    account_id, usage_period_id, reservation_id, kind, request_delta, cost_delta_microusd
  ) values (
    v_account.id, v_period.id, v_reservation.id, 'reserve', case when v_chat then 0 else 1 end, 0
  );

  return jsonb_build_object(
    'allowed', true,
    'reservation_id', v_reservation.id,
    'plan', v_plan.code,
    'model_policy', v_allowance.model_policy,
    'percentage_used', case
      when v_period.budget_microusd is null or v_period.budget_microusd <= 0 then 0
      else least(100, round(100.0 * v_used / v_period.budget_microusd))
    end,
    'task_cost_cap_microusd', v_reservation.cost_cap_microusd,
    'reset_at', v_period.ends_at
  );
end;
$$;

-- Turns already held keep going: no ceiling of their own either, and the time a long one needs.
update public.basecode_turn_reservations
set cost_cap_microusd = null,
    expires_at = greatest(expires_at, now() + interval '2 hours')
where status in ('reserved', 'running') and expires_at > now();
