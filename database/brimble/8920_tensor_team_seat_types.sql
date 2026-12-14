-- Tensor Team: two kinds of seat on one team (decided 2026-12-14), as ChatGPT Business and
-- Claude Team sell theirs. A Standard seat is Tensor Max on the person's own account, a Premium
-- seat Tensor Ultra; a team mixes them as it likes, up to 200 seats. Replaces "every seat on one
-- plan" from 8910: the team keeps how many of each it has paid for, and each seat which kind it is.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_team_plans add column if not exists standard_seats integer not null default 0;
alter table public.tensor_team_plans add column if not exists premium_seats integer not null default 0;
alter table public.tensor_team_plan_seats add column if not exists seat_type text not null default 'standard';
alter table public.tensor_team_plan_invites add column if not exists seat_type text not null default 'standard';
alter table public.tensor_team_plan_payments add column if not exists standard_seats integer not null default 0;
alter table public.tensor_team_plan_payments add column if not exists premium_seats integer not null default 0;
alter table public.tensor_team_plan_payments alter column plan_code drop not null;
alter table public.tensor_team_plan_payments alter column seats drop not null;

-- A team from 8910 had one plan for every seat: Ultra's seats become Premium, any other Standard.
update public.tensor_team_plans
set premium_seats = case when plan_code = 'ultra' then seats else 0 end,
    standard_seats = case when plan_code = 'ultra' then 0 else seats end
where seats > 0 and standard_seats = 0 and premium_seats = 0;
update public.tensor_team_plan_seats s
set seat_type = 'premium'
from public.tensor_team_plans t
where s.team_id = t.id and t.plan_code = 'ultra' and s.seat_type = 'standard';

do $$ begin
  alter table public.tensor_team_plans drop constraint if exists tensor_team_plans_seats_check;
  alter table public.tensor_team_plans add constraint tensor_team_plans_seats_check check (seats between 0 and 200);
  alter table public.tensor_team_plans drop constraint if exists tensor_team_plans_seat_counts_check;
  alter table public.tensor_team_plans add constraint tensor_team_plans_seat_counts_check
    check (standard_seats >= 0 and premium_seats >= 0 and standard_seats + premium_seats <= 200);
  alter table public.tensor_team_plan_seats drop constraint if exists tensor_team_plan_seats_type_check;
  alter table public.tensor_team_plan_seats add constraint tensor_team_plan_seats_type_check check (seat_type in ('standard', 'premium'));
  alter table public.tensor_team_plan_invites drop constraint if exists tensor_team_plan_invites_type_check;
  alter table public.tensor_team_plan_invites add constraint tensor_team_plan_invites_type_check check (seat_type in ('standard', 'premium'));
  alter table public.tensor_team_plan_payments drop constraint if exists tensor_team_plan_payments_seats_check;
  alter table public.tensor_team_plan_payments drop constraint if exists tensor_team_plan_payments_seat_counts_check;
  alter table public.tensor_team_plan_payments add constraint tensor_team_plan_payments_seat_counts_check
    check (standard_seats >= 0 and premium_seats >= 0 and standard_seats + premium_seats between 1 and 200);
end $$;

-- The plan a kind of seat puts on its person's account.
create or replace function public.tensor_team_seat_plan(p_seat_type text)
returns text
language sql
immutable
as $$ select case p_seat_type when 'premium' then 'ultra' else 'max' end $$;

-- As in 8910, with each seat's own plan: Max for Standard, Ultra for Premium. A seat that changed
-- kind starts its plan's month now; a renewal keeps the month's start.
create or replace function public.tensor_team_plan_sync(p_team_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_team public.tensor_team_plans%rowtype;
  v_count integer;
begin
  select * into v_team from public.tensor_team_plans where id = p_team_id;
  if not found or v_team.period_ends_at is null or v_team.period_ends_at <= now() then
    return 0;
  end if;

  update public.basecode_billing_accounts a
  set
    entitlement_starts_at = case
      when a.team_plan_id = v_team.id and a.plan_code = public.tensor_team_seat_plan(s.seat_type) and a.status = 'active'
        and a.entitlement_starts_at is not null and a.entitlement_ends_at > now()
        then a.entitlement_starts_at
      else now()
    end,
    plan_code = public.tensor_team_seat_plan(s.seat_type),
    status = 'active',
    entitlement_ends_at = v_team.period_ends_at,
    team_plan_id = v_team.id,
    model_policy_override = null,
    model_policy_override_until = null
  from public.tensor_team_plan_seats s
  where s.team_id = v_team.id
    and a.user_id = s.user_id
    and (
      a.team_plan_id = v_team.id
      or a.plan_code = 'free'
      or a.status <> 'active'
      or a.entitlement_ends_at is null
      or a.entitlement_ends_at <= now()
    )
    and (
      a.team_plan_id is distinct from v_team.id
      or a.plan_code is distinct from public.tensor_team_seat_plan(s.seat_type)
      or a.entitlement_ends_at is distinct from v_team.period_ends_at
      or a.status <> 'active'
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- As in 8910, for seat counts by kind. A month while one is running is added to its end with the
-- counts paid for; otherwise it starts now. Added seats join the month that is running.
create or replace function public.tensor_team_plan_apply_payment(
  p_payment_id uuid,
  p_transaction_id text,
  p_amount_minor bigint,
  p_currency text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.tensor_team_plan_payments%rowtype;
  v_team public.tensor_team_plans%rowtype;
  v_expected bigint;
  v_days integer;
begin
  select * into v_payment from public.tensor_team_plan_payments where id = p_payment_id for update;
  if not found then raise exception 'tensor_team_payment_missing'; end if;
  if v_payment.status = 'paid' then
    return jsonb_build_object('applied', false, 'already', true, 'team_id', v_payment.team_id);
  end if;
  if nullif(trim(p_transaction_id), '') is null then raise exception 'tensor_team_payment_id_missing'; end if;

  v_expected := case upper(p_currency) when 'NGN' then v_payment.expected_ngn_minor when 'USD' then v_payment.expected_usd_minor end;
  if v_expected is null then raise exception 'tensor_team_payment_currency'; end if;
  if p_amount_minor < v_expected then raise exception 'tensor_team_payment_underpaid'; end if;

  select billing_period_days into v_days from public.basecode_plans where code = 'max';
  v_days := coalesce(v_days, 30);

  select * into v_team from public.tensor_team_plans where id = v_payment.team_id for update;
  if not found then raise exception 'tensor_team_missing'; end if;

  if v_payment.kind = 'period' then
    update public.tensor_team_plans
    set standard_seats = v_payment.standard_seats,
        premium_seats = v_payment.premium_seats,
        seats = v_payment.standard_seats + v_payment.premium_seats,
        plan_code = null,
        period_starts_at = case when v_team.period_ends_at > now() then v_team.period_starts_at else now() end,
        period_ends_at = case
          when v_team.period_ends_at > now() then v_team.period_ends_at + make_interval(days => v_days)
          else now() + make_interval(days => v_days)
        end,
        updated_at = now()
    where id = v_team.id;
  else
    update public.tensor_team_plans
    set standard_seats = least(standard_seats + v_payment.standard_seats, 200),
        premium_seats = least(premium_seats + v_payment.premium_seats, 200 - least(standard_seats + v_payment.standard_seats, 200)),
        seats = least(standard_seats + v_payment.standard_seats + premium_seats + v_payment.premium_seats, 200),
        updated_at = now()
    where id = v_team.id;
  end if;

  update public.tensor_team_plan_payments
  set status = 'paid',
      paid_at = now(),
      provider_transaction_id = left(trim(p_transaction_id), 200),
      paid_amount_minor = p_amount_minor,
      paid_currency = upper(p_currency)
  where id = v_payment.id;

  perform public.tensor_team_plan_sync(v_team.id);

  return jsonb_build_object('applied', true, 'team_id', v_team.id, 'kind', v_payment.kind);
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.tensor_team_plan_sync(uuid)',
    'public.tensor_team_plan_apply_payment(uuid, text, bigint, text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end $$;
