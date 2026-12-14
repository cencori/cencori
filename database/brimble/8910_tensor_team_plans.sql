-- Team plans on Tensor (lib/tensor-team-plan.ts), asked for 2026-12-14.
--
-- One person (the team's owner) pays for a number of seats on one plan, and everyone on a seat
-- gets that plan on their own account: their own projects, their own weekly allowance, their own
-- computer. The owner holds a seat too. This is not project sharing (database/brimble/3900),
-- where the people on a project work on its owner's plan.
--
-- A team's month is paid at once, at the plan's price times its seats, and is put on each seated
-- account as the plan and its end date (basecode_billing_accounts.plan_code and
-- entitlement_ends_at), so everything that already reads an account's plan, here and in the
-- functions that meter usage, reads the team's plan with no change. `team_plan_id` marks the
-- accounts whose plan the team put there; only those are changed when the team renews or a
-- person leaves. Someone already on a plan of their own keeps it, and gets the team's once
-- theirs ends (tensor_team_plan_sync, run daily).
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.tensor_team_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique,
  name text check (name is null or char_length(name) between 1 and 80),
  -- Null until the first month is paid.
  plan_code text references public.basecode_plans(code),
  seats integer not null default 0 check (seats between 0 and 500),
  period_starts_at timestamptz,
  period_ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Everyone on a seat, the owner included. A person is on one team at a time.
create table if not exists public.tensor_team_plan_seats (
  team_id uuid not null references public.tensor_team_plans(id) on delete cascade,
  user_id uuid not null unique,
  role text not null default 'member' check (role in ('owner', 'member')),
  invited_by uuid,
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id)
);

-- Invitations by email. Only a hash of the link's token is kept; the link is sent once. An open
-- invitation holds a seat until it is used, cancelled or runs out.
create table if not exists public.tensor_team_plan_invites (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.tensor_team_plans(id) on delete cascade,
  email text not null,
  token_sha256 text not null unique,
  invited_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz
);

create index if not exists tensor_team_plan_invites_team_idx
  on public.tensor_team_plan_invites (team_id, created_at desc);

-- What a team pays: a month for all its seats (`period`), or seats added for what is left of the
-- month it is in (`seats`). Priced in both currencies when the checkout opens, because the
-- customer picks naira or dollars on Bachs's page afterwards.
create table if not exists public.tensor_team_plan_payments (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.tensor_team_plans(id) on delete restrict,
  kind text not null check (kind in ('period', 'seats')),
  plan_code text not null references public.basecode_plans(code),
  -- For a month, the seats it pays for; for added seats, how many are added.
  seats integer not null check (seats between 1 and 500),
  expected_ngn_minor bigint check (expected_ngn_minor is null or expected_ngn_minor > 0),
  expected_usd_minor bigint check (expected_usd_minor is null or expected_usd_minor > 0),
  currency text not null check (currency in ('NGN', 'USD')),
  provider text not null default 'bachs' check (provider = 'bachs'),
  reference text not null unique,
  provider_checkout_id text unique,
  provider_transaction_id text unique,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  paid_amount_minor bigint,
  paid_currency text check (paid_currency is null or paid_currency in ('NGN', 'USD')),
  paid_by uuid not null,
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists tensor_team_plan_payments_team_idx
  on public.tensor_team_plan_payments (team_id, created_at desc);

-- The team whose plan an account is on, when a team put it there.
alter table public.basecode_billing_accounts add column if not exists team_plan_id uuid;

do $$
declare
  t text;
begin
  foreach t in array array['tensor_team_plans', 'tensor_team_plan_seats', 'tensor_team_plan_invites', 'tensor_team_plan_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on table public.%I from anon, authenticated', t);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant all on table public.%I to service_role', t);
    end if;
  end loop;
end $$;

-- Puts the team's plan on every seated account that may have it: those the team already put it
-- on, and those on no plan of their own (the trial, or a plan that has ended). Someone whose own
-- plan is still running keeps it. A renewal keeps the month's start, so the weeks being counted
-- do not move; anyone new to the plan starts now. Returns how many accounts were changed.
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
  if not found or v_team.plan_code is null or v_team.period_ends_at is null or v_team.period_ends_at <= now() then
    return 0;
  end if;

  update public.basecode_billing_accounts a
  set
    entitlement_starts_at = case
      when a.team_plan_id = v_team.id and a.plan_code = v_team.plan_code and a.status = 'active'
        and a.entitlement_starts_at is not null and a.entitlement_ends_at > now()
        then a.entitlement_starts_at
      else now()
    end,
    plan_code = v_team.plan_code,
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
      or a.plan_code is distinct from v_team.plan_code
      or a.entitlement_ends_at is distinct from v_team.period_ends_at
      or a.status <> 'active'
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Takes someone off a team: their seat goes, and the plan the team put on their account ends now
-- (a plan of their own is left alone).
create or replace function public.tensor_team_plan_release(p_team_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.basecode_billing_accounts
  set entitlement_ends_at = least(coalesce(entitlement_ends_at, now()), now()),
      team_plan_id = null
  where user_id = p_user_id and team_plan_id = p_team_id;

  delete from public.tensor_team_plan_seats where team_id = p_team_id and user_id = p_user_id;
  return found;
end;
$$;

-- Applies a verified payment to its team, once. A month on the plan already running is added to
-- its end; a month on another plan, or after the last one ended, starts now. Added seats join the
-- month that is running. A second delivery of the same payment changes nothing.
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
  v_plan public.basecode_plans%rowtype;
  v_expected bigint;
  v_running boolean;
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

  select * into v_plan from public.basecode_plans where code = v_payment.plan_code and enabled;
  if not found or v_plan.code = 'free' then raise exception 'basecode_paid_plan_unavailable'; end if;

  select * into v_team from public.tensor_team_plans where id = v_payment.team_id for update;
  if not found then raise exception 'tensor_team_missing'; end if;
  v_running := v_team.plan_code is not null and v_team.period_ends_at > now();

  if v_payment.kind = 'period' then
    if v_running and v_team.plan_code = v_plan.code then
      update public.tensor_team_plans
      set seats = v_payment.seats,
          period_ends_at = v_team.period_ends_at + make_interval(days => v_plan.billing_period_days),
          updated_at = now()
      where id = v_team.id;
    else
      update public.tensor_team_plans
      set plan_code = v_plan.code,
          seats = v_payment.seats,
          period_starts_at = now(),
          period_ends_at = now() + make_interval(days => v_plan.billing_period_days),
          updated_at = now()
      where id = v_team.id;
    end if;
  else
    -- Seats bought for a month that has since ended, or on another plan, still count: the team
    -- keeps them for its next month rather than losing what was paid.
    update public.tensor_team_plans
    set seats = least(seats + v_payment.seats, 500),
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
    'public.tensor_team_plan_release(uuid, uuid)',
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
