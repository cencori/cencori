-- Apple In-App Purchase as a second way to pay for Tensor (2026-12-19).
--
-- The iPhone app sells the plans as auto-renewable subscriptions and credits as consumables
-- through the App Store, as Apple requires for digital goods. Cencori verifies each signed
-- transaction (lib/tensor-apple.ts) and records it in the same tables Bachs uses, with provider
-- 'apple':
--   - a subscription month: basecode_payments + basecode_subscriptions (provider_subscription_id
--     is Apple's originalTransactionId) + the account's entitlement, by tensor_apply_apple_period;
--   - credits: a tensor_refills row whose reference is apple-<transactionId>, applied by
--     tensor_apply_refill as any other top-up, and set 'refunded' if Apple refunds it.
-- Every statement can run again (brimble-apply-sql re-runs a file when it changes).

-- ── Which providers the billing tables accept ──────────────────────────────
-- The checks were declared inline, so their names are Postgres's; find them by what they say.
do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in (
        'public.basecode_payments'::regclass,
        'public.basecode_subscriptions'::regclass,
        'public.tensor_refills'::regclass
      )
      and pg_get_constraintdef(c.oid) ilike '%provider%'
      and pg_get_constraintdef(c.oid) not ilike '%apple%'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;

  if not exists (select 1 from pg_constraint where conname = 'basecode_payments_provider_allowed') then
    alter table public.basecode_payments
      add constraint basecode_payments_provider_allowed
      check (provider in ('flutterwave', 'bachs', 'apple'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'basecode_subscriptions_provider_allowed') then
    alter table public.basecode_subscriptions
      add constraint basecode_subscriptions_provider_allowed
      check (provider in ('flutterwave', 'bachs', 'manual', 'apple'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tensor_refills_provider_allowed') then
    alter table public.tensor_refills
      add constraint tensor_refills_provider_allowed
      check (provider in ('bachs', 'apple'));
  end if;
end $$;

-- ── A refunded top-up ──────────────────────────────────────────────────────
-- tensor_credit_balance counts only 'paid' rows, so a refunded one stops counting.
do $$
declare
  r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid = 'public.tensor_refills'::regclass
      and pg_get_constraintdef(c.oid) ilike '%status%'
      and pg_get_constraintdef(c.oid) not ilike '%refunded%'
  loop
    execute format('alter table public.tensor_refills drop constraint %I', r.conname);
  end loop;

  if not exists (select 1 from pg_constraint where conname = 'tensor_refills_status_allowed') then
    alter table public.tensor_refills
      add constraint tensor_refills_status_allowed
      check (status in ('pending', 'paid', 'failed', 'expired', 'refunded'));
  end if;
end $$;

-- ── A month of an App Store subscription ───────────────────────────────────
-- What basecode_apply_subscription_period does for Bachs, for Apple: records the transaction once,
-- points the account's one subscription at Apple's, and sets the plan to exactly the period Apple
-- says was paid for. Apple has already charged what its price for the product is, in whatever
-- currency the customer's storefront uses, so the payment is recorded at the plan's dollar price
-- (the real price and currency are in the payload) and nothing is checked against it.
--
-- An earlier transaction of the same subscription arriving after a later one (a retried
-- notification, a restore) changes nothing.
create or replace function public.tensor_apply_apple_period(
  p_account_id uuid,
  p_plan_code text,
  p_original_transaction_id text,
  p_transaction_id text,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.basecode_plans%rowtype;
  v_account public.basecode_billing_accounts%rowtype;
  v_subscription public.basecode_subscriptions%rowtype;
  v_same boolean := false;
  v_recorded boolean := false;
begin
  select * into v_plan from public.basecode_plans where code = p_plan_code and enabled;
  if not found or v_plan.code not in ('starter', 'builder', 'pro', 'max', 'ultra') then
    raise exception 'basecode_paid_plan_unavailable';
  end if;
  if nullif(trim(p_original_transaction_id), '') is null or nullif(trim(p_transaction_id), '') is null then
    raise exception 'tensor_apple_transaction_missing';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end <= p_period_start then
    raise exception 'basecode_subscription_period_invalid';
  end if;

  select * into v_account
  from public.basecode_billing_accounts
  where id = p_account_id
  for update;
  if not found then raise exception 'basecode_account_missing'; end if;

  select * into v_subscription from public.basecode_subscriptions where account_id = v_account.id;
  v_same := found
    and v_subscription.provider = 'apple'
    and v_subscription.provider_subscription_id = p_original_transaction_id;
  if v_same and v_subscription.current_period_end > p_period_end then
    return jsonb_build_object('applied', false, 'stale', true, 'account_id', v_account.id);
  end if;

  insert into public.basecode_payments(
    account_id, checkout_session_id, provider, provider_transaction_id,
    reference, amount_minor, currency, status, provider_payload, paid_at
  ) values (
    v_account.id, null, 'apple', left(trim(p_transaction_id), 200),
    left('apple-' || trim(p_transaction_id), 200),
    greatest(coalesce(v_plan.price_usd_minor, 1), 1), 'USD', 'successful',
    coalesce(p_payload, '{}'::jsonb), p_period_start
  )
  on conflict do nothing;
  v_recorded := found;

  insert into public.basecode_subscriptions(
    account_id, plan_code, provider, provider_subscription_id, status, currency,
    current_period_start, current_period_end
  ) values (
    v_account.id, v_plan.code, 'apple', left(trim(p_original_transaction_id), 200), 'active',
    'USD', p_period_start, p_period_end
  )
  on conflict (account_id) do update set
    plan_code = excluded.plan_code,
    provider = 'apple',
    provider_subscription_id = excluded.provider_subscription_id,
    status = 'active',
    currency = excluded.currency,
    current_period_start = excluded.current_period_start,
    current_period_end = excluded.current_period_end,
    -- Whether it renews is the renewal-status notification's to say; a new subscription renews.
    cancel_at_period_end = case when v_same then public.basecode_subscriptions.cancel_at_period_end else false end,
    canceled_at = null,
    updated_at = now();

  update public.basecode_billing_accounts
  set
    plan_code = v_plan.code,
    status = 'active',
    entitlement_starts_at = p_period_start,
    entitlement_ends_at = p_period_end,
    model_policy_override = null,
    model_policy_override_until = null
  where id = v_account.id;

  return jsonb_build_object(
    'applied', true,
    'payment_recorded', v_recorded,
    'account_id', v_account.id,
    'plan', v_plan.code,
    'period_start', p_period_start,
    'period_end', p_period_end
  );
end;
$$;

revoke all on function public.tensor_apply_apple_period(
  uuid, text, text, text, timestamptz, timestamptz, jsonb
) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.tensor_apply_apple_period(
      uuid, text, text, text, timestamptz, timestamptz, jsonb
    ) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tensor_apply_apple_period(
      uuid, text, text, text, timestamptz, timestamptz, jsonb
    ) to service_role;
  end if;
end $$;
