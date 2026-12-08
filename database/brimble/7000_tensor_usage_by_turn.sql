-- A model call is checked against, and its cost recorded on, the turn it was made in.
--
-- basecode_gateway_access and basecode_record_gateway_usage took the person's newest turn. One turn
-- at a time, that was the turn. Now a person's turns run side by side (a bot's work in the
-- background beside its conversation, the bots of a group one after another, a computer's job), and
-- the newest is often another: one turn's cost was counted against another's ceiling, which then
-- refused a call it had not made. Each takes the turn's key now (p_turn_key, the key it was reserved
-- with); a call that gives none is taken as before.
--
-- Replaces only the functions: no table is altered, so this never waits behind a backup. The old
-- signatures go first, so a call by name (p_user_id alone, from the build still serving) finds the
-- one function, its key defaulting to null.

drop function if exists public.basecode_gateway_access(uuid);
drop function if exists public.basecode_record_gateway_usage(uuid, text, bigint);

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
    and (p_turn_key is null or client_turn_key = p_turn_key)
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

  if v_period.budget_microusd is not null
    and greatest(v_period.cost_used_microusd - v_period.cost_reset_microusd, 0) >= v_period.budget_microusd then
    return jsonb_build_object(
      'allowed', false,
      'reason', case when v_period.plan_code = 'free' then 'trial_limit' else 'pass_budget_limit' end,
      'plan', v_plan.code,
      'reset_at', v_period.ends_at
    );
  end if;

  select * into v_allowance from public.basecode_allowance_period(v_account.id);

  return jsonb_build_object(
    'allowed', true,
    'reservation_id', v_reservation.id,
    'plan', v_plan.code,
    'model_policy', v_allowance.model_policy,
    'reset_at', v_period.ends_at
  );
end;
$$;

create or replace function public.basecode_record_gateway_usage(
  p_user_id uuid,
  p_gateway_request_id text,
  p_cost_microusd bigint,
  p_turn_key text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_reservation public.basecode_turn_reservations%rowtype;
  v_inserted bigint;
begin
  if p_user_id is null or nullif(trim(p_gateway_request_id), '') is null or p_cost_microusd < 0 then
    return false;
  end if;

  select id into v_account_id
  from public.basecode_billing_accounts
  where user_id = p_user_id;
  if v_account_id is null then return false; end if;

  -- The usage of a call is recorded after the answer has streamed, by which time a
  -- short task may already have closed. It still belongs to that task, so the
  -- newest one is taken whether or not it is still open.
  select * into v_reservation
  from public.basecode_turn_reservations
  where account_id = v_account_id
    and created_at > now() - interval '2 hours'
    and status in ('reserved', 'running', 'completed', 'released')
    -- The turn the call was made in, when it says which (p_turn_key); else, as before, the newest.
    and (p_turn_key is null or client_turn_key = p_turn_key)
  order by (status in ('reserved', 'running')) desc, created_at desc
  limit 1
  for update;
  if not found then return false; end if;

  insert into public.basecode_usage_events(
    account_id, usage_period_id, reservation_id, kind, cost_delta_microusd, gateway_request_id
  ) values (
    v_account_id, v_reservation.usage_period_id, v_reservation.id,
    'gateway_usage', p_cost_microusd, left(trim(p_gateway_request_id), 200)
  )
  on conflict (gateway_request_id) where gateway_request_id is not null do nothing
  returning id into v_inserted;

  if v_inserted is null then return true; end if;

  update public.basecode_usage_periods
  set cost_used_microusd = cost_used_microusd + p_cost_microusd
  where id = v_reservation.usage_period_id;

  -- A task given back for having made no call has made one: it counts again.
  if v_reservation.status = 'released'
    and not exists (
      select 1 from public.basecode_chat_reservations where reservation_id = v_reservation.id
    ) then
    update public.basecode_usage_periods
    set requests_used = requests_used + 1
    where id = v_reservation.usage_period_id;

    insert into public.basecode_usage_events(
      account_id, usage_period_id, reservation_id, kind, request_delta, cost_delta_microusd
    ) values (
      v_account_id, v_reservation.usage_period_id, v_reservation.id, 'adjustment', 1, 0
    );
  end if;

  update public.basecode_turn_reservations
  set status = case
        when status = 'reserved' then 'running'
        when status = 'released' then 'completed'
        else status
      end,
      actual_cost_microusd = actual_cost_microusd + p_cost_microusd,
      gateway_calls = gateway_calls + 1
  where id = v_reservation.id;

  return true;
end;
$$;
