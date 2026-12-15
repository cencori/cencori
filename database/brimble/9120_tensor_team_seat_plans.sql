-- Tensor Business: a seat may be any of Builder, Pro, Max or Ultra (decided 2026-12-15, after a
-- customer's boss wanted Builder for his team). Before, 8920 had two kinds: Standard (Max) and
-- Premium (Ultra). Those keep their names in the data, so nothing is rewritten and the code that
-- was running while this applies keeps working: 'standard' is a Max seat, 'premium' an Ultra
-- seat, and 'builder' and 'pro' are new. Starter and Free are not sold as seats.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_team_plans add column if not exists builder_seats integer not null default 0;
alter table public.tensor_team_plans add column if not exists pro_seats integer not null default 0;
alter table public.tensor_team_plan_payments add column if not exists builder_seats integer not null default 0;
alter table public.tensor_team_plan_payments add column if not exists pro_seats integer not null default 0;

do $$ begin
  alter table public.tensor_team_plans drop constraint if exists tensor_team_plans_seat_counts_check;
  alter table public.tensor_team_plans add constraint tensor_team_plans_seat_counts_check
    check (builder_seats >= 0 and pro_seats >= 0 and standard_seats >= 0 and premium_seats >= 0
      and builder_seats + pro_seats + standard_seats + premium_seats <= 200);
  alter table public.tensor_team_plan_seats drop constraint if exists tensor_team_plan_seats_type_check;
  alter table public.tensor_team_plan_seats add constraint tensor_team_plan_seats_type_check
    check (seat_type in ('builder', 'pro', 'standard', 'premium'));
  alter table public.tensor_team_plan_invites drop constraint if exists tensor_team_plan_invites_type_check;
  alter table public.tensor_team_plan_invites add constraint tensor_team_plan_invites_type_check
    check (seat_type in ('builder', 'pro', 'standard', 'premium'));
  alter table public.tensor_team_plan_payments drop constraint if exists tensor_team_plan_payments_seat_counts_check;
  alter table public.tensor_team_plan_payments add constraint tensor_team_plan_payments_seat_counts_check
    check (builder_seats >= 0 and pro_seats >= 0 and standard_seats >= 0 and premium_seats >= 0
      and builder_seats + pro_seats + standard_seats + premium_seats between 1 and 200);
end $$;

-- The plan a kind of seat puts on its person's account.
create or replace function public.tensor_team_seat_plan(p_seat_type text)
returns text
language sql
immutable
as $$
  select case p_seat_type
    when 'builder' then 'builder'
    when 'pro' then 'pro'
    when 'premium' then 'ultra'
    else 'max'
  end
$$;

-- As in 8920, for four kinds of seat. A month while one is running is added to its end with the
-- counts paid for; otherwise it starts now. Added seats join the month that is running; should
-- two payments for added seats cross 200 together, the dearest seats are kept first.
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
  v_room integer;
  v_premium integer;
  v_standard integer;
  v_pro integer;
  v_builder integer;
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
    set builder_seats = v_payment.builder_seats,
        pro_seats = v_payment.pro_seats,
        standard_seats = v_payment.standard_seats,
        premium_seats = v_payment.premium_seats,
        seats = v_payment.builder_seats + v_payment.pro_seats + v_payment.standard_seats + v_payment.premium_seats,
        plan_code = null,
        period_starts_at = case when v_team.period_ends_at > now() then v_team.period_starts_at else now() end,
        period_ends_at = case
          when v_team.period_ends_at > now() then v_team.period_ends_at + make_interval(days => v_days)
          else now() + make_interval(days => v_days)
        end,
        updated_at = now()
    where id = v_team.id;
  else
    v_room := greatest(200 - (v_team.builder_seats + v_team.pro_seats + v_team.standard_seats + v_team.premium_seats), 0);
    v_premium := least(v_payment.premium_seats, v_room);
    v_room := v_room - v_premium;
    v_standard := least(v_payment.standard_seats, v_room);
    v_room := v_room - v_standard;
    v_pro := least(v_payment.pro_seats, v_room);
    v_room := v_room - v_pro;
    v_builder := least(v_payment.builder_seats, v_room);
    update public.tensor_team_plans
    set builder_seats = builder_seats + v_builder,
        pro_seats = pro_seats + v_pro,
        standard_seats = standard_seats + v_standard,
        premium_seats = premium_seats + v_premium,
        seats = builder_seats + pro_seats + standard_seats + premium_seats + v_builder + v_pro + v_standard + v_premium,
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
