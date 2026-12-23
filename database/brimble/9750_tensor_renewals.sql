-- Tensor plans that renew by themselves (lib/tensor-renewals.ts).
--
-- A month is paid for once. Someone who paid by card, having been told, has the next one charged
-- to that card; someone who put money in their balance has it taken from there. New tables rather
-- than new columns: altering a busy table waits behind the database's backups.

create table if not exists public.tensor_renewals (
  account_id uuid primary key references public.basecode_billing_accounts(id) on delete cascade,
  auto_renew boolean not null default false,
  -- When they last opened a checkout that said the card would be kept, and its currency: the
  -- card counts only if one is saved after that.
  consented_at timestamptz,
  consent_currency text check (consent_currency is null or consent_currency in ('NGN', 'USD')),
  -- The saved card: Bachs keeps it, this is what to show and what to charge.
  customer_id text,
  payment_method_id text,
  card_brand text,
  card_last4 text,
  card_currency text check (card_currency is null or card_currency in ('NGN', 'USD')),
  -- The month's end they were last told would renew, and when. A card is never charged unsaid.
  noticed_for timestamptz,
  noticed_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Every try at renewing a month, from the card or the balance.
create table if not exists public.tensor_renewal_charges (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.basecode_billing_accounts(id) on delete restrict,
  -- The end of the month it renews: one renewal for each.
  for_end timestamptz not null,
  plan_code text not null references public.basecode_plans(code),
  source text not null check (source in ('card', 'balance')),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency in ('NGN', 'USD')),
  status text not null default 'processing' check (status in ('processing', 'paid', 'failed')),
  provider_payment_id text,
  failure_code text,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create unique index if not exists tensor_renewal_charges_one_idx
  on public.tensor_renewal_charges (account_id, for_end) where status in ('processing', 'paid');
create index if not exists tensor_renewal_charges_account_idx on public.tensor_renewal_charges (account_id, for_end);
create index if not exists tensor_renewal_charges_processing_idx on public.tensor_renewal_charges (created_at) where status = 'processing';

-- Money put in the balance.
create table if not exists public.tensor_balance_topups (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.basecode_billing_accounts(id) on delete restrict,
  reference text not null unique,
  provider_checkout_id text unique,
  provider_transaction_id text unique,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency in ('NGN', 'USD')),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  -- Given back by hand, when it ever is.
  refunded_minor bigint not null default 0 check (refunded_minor >= 0 and refunded_minor <= amount_minor),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index if not exists tensor_balance_topups_account_idx on public.tensor_balance_topups (account_id) where status = 'paid';

alter table public.tensor_renewals enable row level security;
alter table public.tensor_renewal_charges enable row level security;
alter table public.tensor_balance_topups enable row level security;

create or replace function public.tensor_plan_balance(p_account_id uuid, p_currency text)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select sum(amount_minor - refunded_minor) from public.tensor_balance_topups
      where account_id = p_account_id and currency = p_currency and status = 'paid'), 0)::bigint
    - coalesce((select sum(amount_minor) from public.tensor_renewal_charges
      where account_id = p_account_id and currency = p_currency and source = 'balance' and status = 'paid'), 0)::bigint;
$$;

-- Money that arrived, once. It also turns renewing on: that is what the money is for.
create or replace function public.tensor_balance_topup_paid(p_topup_id uuid, p_transaction_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_topup public.tensor_balance_topups%rowtype;
begin
  select * into v_topup from public.tensor_balance_topups where id = p_topup_id for update;
  if not found then raise exception 'tensor_topup_missing'; end if;
  if v_topup.status = 'paid' then
    return jsonb_build_object('applied', false, 'account_id', v_topup.account_id);
  end if;
  update public.tensor_balance_topups
  set status = 'paid', paid_at = now(), provider_transaction_id = p_transaction_id
  where id = v_topup.id;
  insert into public.tensor_renewals (account_id, auto_renew) values (v_topup.account_id, true)
  on conflict (account_id) do update set auto_renew = true, updated_at = now();
  return jsonb_build_object('applied', true, 'account_id', v_topup.account_id);
end;
$$;

-- The plan an account would renew: the one whose month ends (or ended) at p_for_end, still theirs.
-- Locks the account, so a payment landing at the same moment waits, or is seen.
create or replace function public.tensor_renewable_plan(p_account_id uuid, p_for_end timestamptz)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan text;
begin
  select a.plan_code into v_plan
  from public.basecode_billing_accounts a
  where a.id = p_account_id and a.status = 'active' and a.plan_code <> 'free'
    and a.entitlement_ends_at = p_for_end
  for update;
  if not found then return null; end if;
  if not exists (select 1 from public.tensor_renewals r where r.account_id = p_account_id and r.auto_renew) then
    return null;
  end if;
  if exists (select 1 from public.tensor_renewal_charges c
    where c.account_id = p_account_id and c.for_end = p_for_end and c.status in ('processing', 'paid')) then
    return null;
  end if;
  return v_plan;
end;
$$;

-- A month from the balance: all of it here, or none of it.
create or replace function public.tensor_renew_from_balance(p_account_id uuid, p_for_end timestamptz, p_currency text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan text := public.tensor_renewable_plan(p_account_id, p_for_end);
  v_price bigint;
  v_ends_at timestamptz;
begin
  if v_plan is null then return jsonb_build_object('renewed', false, 'reason', 'not_due'); end if;
  select case p_currency when 'NGN' then price_ngn_minor when 'USD' then price_usd_minor end into v_price
  from public.basecode_plans where code = v_plan and enabled;
  if v_price is null or v_price <= 0 then return jsonb_build_object('renewed', false, 'reason', 'no_price'); end if;
  if public.tensor_plan_balance(p_account_id, p_currency) < v_price then
    return jsonb_build_object('renewed', false, 'reason', 'not_enough');
  end if;
  insert into public.tensor_renewal_charges (account_id, for_end, plan_code, source, amount_minor, currency, status, settled_at)
  values (p_account_id, p_for_end, v_plan, 'balance', v_price, p_currency, 'paid', now());
  v_ends_at := public.basecode_grant_pass(p_account_id, v_plan, now());
  return jsonb_build_object('renewed', true, 'plan', v_plan, 'ends_at', v_ends_at, 'amount_minor', v_price);
end;
$$;

-- Takes the right to charge the card for a month: its id, or null when it is not to be charged.
-- At most three tries, a day apart, and only a day or more after they were told.
create or replace function public.tensor_renewal_begin(p_account_id uuid, p_for_end timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan text := public.tensor_renewable_plan(p_account_id, p_for_end);
  v_card public.tensor_renewals%rowtype;
  v_price bigint;
  v_id uuid;
begin
  if v_plan is null then return null; end if;
  select * into v_card from public.tensor_renewals where account_id = p_account_id;
  if v_card.payment_method_id is null or v_card.customer_id is null or v_card.card_currency is null then return null; end if;
  if v_card.noticed_for is distinct from p_for_end or v_card.noticed_at > now() - interval '24 hours' then return null; end if;
  if (select count(*) >= 3 or max(created_at) > now() - interval '20 hours'
      from public.tensor_renewal_charges where account_id = p_account_id and for_end = p_for_end) then
    return null;
  end if;
  select case v_card.card_currency when 'NGN' then price_ngn_minor when 'USD' then price_usd_minor end into v_price
  from public.basecode_plans where code = v_plan and enabled;
  if v_price is null or v_price <= 0 then return null; end if;
  insert into public.tensor_renewal_charges (account_id, for_end, plan_code, source, amount_minor, currency)
  values (p_account_id, p_for_end, v_plan, 'card', v_price, v_card.card_currency)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'plan', v_plan, 'amount_minor', v_price, 'currency', v_card.card_currency,
    'customer_id', v_card.customer_id, 'payment_method_id', v_card.payment_method_id);
end;
$$;

-- How a card's charge ended. Paid counts once, however often it is reported, and counts even when
-- the charge had been given up on: the money was taken.
create or replace function public.tensor_renewal_settle(
  p_charge_id uuid,
  p_paid boolean,
  p_payment_id text,
  p_amount_minor bigint default null,
  p_currency text default null,
  p_failure_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charge public.tensor_renewal_charges%rowtype;
  v_ends_at timestamptz;
begin
  select * into v_charge from public.tensor_renewal_charges where id = p_charge_id;
  if not found then raise exception 'tensor_renewal_missing'; end if;
  -- The account first, in the same order as everywhere else.
  perform 1 from public.basecode_billing_accounts where id = v_charge.account_id for update;
  select * into v_charge from public.tensor_renewal_charges where id = p_charge_id for update;
  if v_charge.status = 'paid' then return jsonb_build_object('changed', false, 'account_id', v_charge.account_id); end if;

  if not p_paid then
    if v_charge.status = 'failed' then return jsonb_build_object('changed', false, 'account_id', v_charge.account_id); end if;
    update public.tensor_renewal_charges
    set status = 'failed', settled_at = now(), failure_code = left(p_failure_code, 100),
      provider_payment_id = coalesce(p_payment_id, provider_payment_id)
    where id = v_charge.id;
    return jsonb_build_object('changed', true, 'account_id', v_charge.account_id);
  end if;

  if nullif(trim(p_payment_id), '') is null then raise exception 'basecode_payment_id_missing'; end if;
  if p_currency is distinct from v_charge.currency then raise exception 'basecode_payment_currency_mismatch'; end if;
  if p_amount_minor is null or p_amount_minor < v_charge.amount_minor then raise exception 'basecode_payment_underpaid'; end if;

  insert into public.basecode_payments (account_id, checkout_session_id, provider, provider_transaction_id, reference,
    amount_minor, currency, status, payment_method, paid_at)
  values (v_charge.account_id, null, 'bachs', left(p_payment_id, 200), 'renewal-' || replace(v_charge.id::text, '-', ''),
    p_amount_minor, p_currency, 'successful', 'saved_card', now())
  on conflict do nothing;
  v_ends_at := public.basecode_grant_pass(v_charge.account_id, v_charge.plan_code, now());
  -- Another try may hold the month (this one had been given up on): the money still buys a month.
  update public.tensor_renewal_charges
  set status = 'paid', settled_at = now(), provider_payment_id = p_payment_id, failure_code = null,
    for_end = case when exists (select 1 from public.tensor_renewal_charges o
      where o.account_id = v_charge.account_id and o.for_end = v_charge.for_end and o.id <> v_charge.id and o.status in ('processing', 'paid'))
      then v_ends_at + interval '1 microsecond' else for_end end
  where id = v_charge.id;
  return jsonb_build_object('changed', true, 'account_id', v_charge.account_id, 'plan', v_charge.plan_code, 'ends_at', v_ends_at);
end;
$$;

do $$
declare
  v_name text;
begin
  foreach v_name in array array['tensor_renewals', 'tensor_renewal_charges', 'tensor_balance_topups'] loop
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on table public.%I from anon, authenticated', v_name); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant all on table public.%I to service_role', v_name); end if;
  end loop;
  foreach v_name in array array['tensor_plan_balance(uuid, text)', 'tensor_balance_topup_paid(uuid, text)',
    'tensor_renewable_plan(uuid, timestamptz)', 'tensor_renew_from_balance(uuid, timestamptz, text)',
    'tensor_renewal_begin(uuid, timestamptz)', 'tensor_renewal_settle(uuid, boolean, text, bigint, text, text)'] loop
    execute format('revoke all on function public.%s from public', v_name);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon, authenticated', v_name); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', v_name); end if;
  end loop;
end $$;
