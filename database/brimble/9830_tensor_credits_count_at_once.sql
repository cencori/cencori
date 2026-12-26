-- Credits count the moment they are bought. The check on each model call read the allowance saved
-- when the turn began, so a task already working when its person topped up was stopped as "Usage
-- exhausted" with their credits untouched (26 Dec 2026).
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create or replace function public.basecode_gateway_access(p_user_id uuid, p_turn_key text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.basecode_billing_accounts%rowtype;
  v_plan public.basecode_plans%rowtype;
  v_period public.basecode_usage_periods%rowtype;
  v_reservation public.basecode_turn_reservations%rowtype;
  v_allowance record;
begin
  select * into v_account
  from public.basecode_billing_accounts
  where user_id = p_user_id;

  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'account_missing');
  end if;

  select * into v_plan
  from public.basecode_plans
  where code = public.basecode_effective_plan(v_account) and enabled;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'plan_unavailable');
  end if;

  -- The turn the call is part of, when it says which (p_turn_key); else, as before, the newest
  -- open one. With turns running side by side, only the first is right.
  select * into v_reservation
  from public.basecode_turn_reservations
  where account_id = v_account.id
    and status in ('reserved', 'running')
    and expires_at > now()
    and (p_turn_key is null or client_turn_key::text = p_turn_key)
  order by created_at desc
  limit 1;

  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'turn_not_reserved', 'plan', v_plan.code);
  end if;

  select * into v_period from public.basecode_usage_periods where id = v_reservation.usage_period_id;

  if v_reservation.cost_cap_microusd is not null
    and v_reservation.actual_cost_microusd >= v_reservation.cost_cap_microusd then
    return jsonb_build_object(
      'allowed', false, 'reason', 'task_cost_limit',
      'plan', v_plan.code, 'reset_at', v_period.ends_at
    );
  end if;

  -- What the period may cost is worked out now, not read from when the turn began: credits bought
  -- while a task is working count for that task. Another period (the week turned, the plan changed)
  -- keeps its own figure, since the turn's cost is still charged to the period it began in.
  select * into v_allowance from public.basecode_allowance_period(v_account.id);
  if v_allowance.plan_code = v_period.plan_code
    and v_allowance.starts_at = v_period.starts_at
    and v_allowance.budget_microusd is distinct from v_period.budget_microusd then
    update public.basecode_usage_periods
    set budget_microusd = v_allowance.budget_microusd, updated_at = now()
    where id = v_period.id
    returning * into v_period;
  end if;

  if v_period.budget_microusd is not null
    and greatest(v_period.cost_used_microusd - v_period.cost_reset_microusd, 0) >= v_period.budget_microusd then
    return jsonb_build_object(
      'allowed', false,
      'reason', case when v_period.plan_code = 'free' then 'trial_limit' else 'pass_budget_limit' end,
      'plan', v_plan.code,
      'reset_at', v_period.ends_at
    );
  end if;

  return jsonb_build_object(
    'allowed', true,
    'reservation_id', v_reservation.id,
    'plan', v_plan.code,
    'model_policy', v_allowance.model_policy,
    'reset_at', v_period.ends_at
  );
end;
$$;
