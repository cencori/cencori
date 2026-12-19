-- Charging your own customers, made right (2026-12-18).
--
-- Before this, the amounts were wrong in several ways at once: the project's
-- default markup never reached the request path (a customer with no plan, and
-- every new customer's first call, was billed at cost); a plan's currency was a
-- label (₦5 a request was charged as $5); spend limits compared provider cost,
-- not what the customer is charged; provider cost and token splits stopped
-- adding up after a period's first call; invoices summed daily rows over
-- overlapping date ranges, so usage could be billed twice; and test traffic was
-- invoiced.
--
-- Now:
--   * end_user_usage_events is the ledger: one row per billable event, keyed by
--     (project_id, ref) so a retried report is never billed twice. Invoices read
--     it by exact time range.
--   * record_end_user_usage prices an event in one place: the customer's plan,
--     else the project's default plan, else the project's default markup; flat
--     or tiered/volume pricing on month-to-date tokens; in the plan's currency
--     (USD or NGN; naira at the rate the caller passes, Cencori's ₦ rate). It
--     writes the ledger row and the daily/monthly rows the limits read.
--   * check_end_user_quota resolves the same plan (new customers included) and
--     compares spend limits with what the customer is charged, in the plan's
--     currency.
--   * The 20% "platform commission" is gone: nothing ever collected it. Cencori
--     charges a fee on paid invoices instead (lib/end-user-invoices.ts).
-- Idempotent.

-- ── Currency: USD or NGN ────────────────────────────────────────────────────
-- Other codes were labels over dollar amounts, so they were always charged in
-- dollars; say so.
UPDATE public.rate_plans SET currency = 'USD', updated_at = now()
 WHERE currency IS NULL OR upper(currency) NOT IN ('USD', 'NGN');
UPDATE public.rate_plans SET currency = upper(currency) WHERE currency <> upper(currency);
ALTER TABLE public.rate_plans ALTER COLUMN currency SET DEFAULT 'USD';
ALTER TABLE public.rate_plans DROP CONSTRAINT IF EXISTS rate_plans_currency_check;
ALTER TABLE public.rate_plans ADD CONSTRAINT rate_plans_currency_check CHECK (currency IN ('USD', 'NGN'));

-- Naira amounts outgrow the old widths (DECIMAL(10,4) tops out under ₦1m).
ALTER TABLE public.rate_plans ALTER COLUMN daily_cost_limit_usd TYPE numeric(20,4);
ALTER TABLE public.rate_plans ALTER COLUMN monthly_cost_limit_usd TYPE numeric(20,4);
ALTER TABLE public.rate_plans ALTER COLUMN flat_rate_per_request TYPE numeric(20,6);
COMMENT ON COLUMN public.rate_plans.daily_cost_limit_usd IS 'Most the customer can be charged in a UTC day, in the plan''s currency (the name predates currencies).';
COMMENT ON COLUMN public.rate_plans.monthly_cost_limit_usd IS 'Most the customer can be charged in a UTC month, in the plan''s currency (the name predates currencies).';
COMMENT ON COLUMN public.rate_plans.flat_rate_per_request IS 'Added to every request, in the plan''s currency.';
-- A plan with no markup of its own uses the project's default markup.
ALTER TABLE public.rate_plans ALTER COLUMN markup_percentage DROP DEFAULT;
COMMENT ON COLUMN public.rate_plans.markup_percentage IS 'Markup on cost, percent. NULL: the project''s default markup (projects.customer_markup_percentage).';
COMMENT ON COLUMN public.rate_plans.pricing_tiers IS '[{up_to, unit_amount}]: unit_amount per token in the plan''s currency, up_to in month-to-date tokens (null = no ceiling).';

-- ── Usage rows: the charge in the row's own currency ─────────────────────────
ALTER TABLE public.end_user_usage ADD COLUMN IF NOT EXISTS customer_charge numeric(24,6) NOT NULL DEFAULT 0;
ALTER TABLE public.end_user_usage ADD COLUMN IF NOT EXISTS cost_basis_usd numeric(24,8) NOT NULL DEFAULT 0;
ALTER TABLE public.end_user_usage ALTER COLUMN total_cost_usd TYPE numeric(24,8);
ALTER TABLE public.end_user_usage ALTER COLUMN provider_cost_usd TYPE numeric(24,8);
ALTER TABLE public.end_user_usage ALTER COLUMN customer_charge_usd TYPE numeric(24,8);
-- Rows written before this were all in dollars, whatever their label said.
UPDATE public.end_user_usage SET customer_charge = customer_charge_usd
 WHERE customer_charge = 0 AND customer_charge_usd <> 0;
COMMENT ON COLUMN public.end_user_usage.customer_charge IS 'What the customer is charged, in this row''s currency.';
COMMENT ON COLUMN public.end_user_usage.customer_charge_usd IS 'The same charge in dollars, for totals across currencies.';
COMMENT ON COLUMN public.end_user_usage.cost_basis_usd IS 'What the usage cost the project (Cencori''s charge, or the provider cost on its own keys).';

-- ── The ledger ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.end_user_usage_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    end_user_id uuid NOT NULL REFERENCES public.end_users(id) ON DELETE CASCADE,
    environment text NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'test')),
    -- The request id, or another id unique to the event in the project.
    ref text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    -- model: a model call. platform: a platform meter (agent run, tool call,
    -- memory, web, WhatsApp...). external: reported through usage-events.
    kind text NOT NULL DEFAULT 'model' CHECK (kind IN ('model', 'platform', 'external')),
    meter text,
    model text,
    prompt_tokens bigint NOT NULL DEFAULT 0,
    completion_tokens bigint NOT NULL DEFAULT 0,
    total_tokens bigint NOT NULL DEFAULT 0,
    provider_cost_usd numeric(24,8) NOT NULL DEFAULT 0,
    cost_basis_usd numeric(24,8) NOT NULL DEFAULT 0,
    currency text NOT NULL DEFAULT 'USD',
    charge numeric(24,6) NOT NULL DEFAULT 0,
    charge_usd numeric(24,8) NOT NULL DEFAULT 0,
    rate_plan_id uuid REFERENCES public.rate_plans(id) ON DELETE SET NULL,
    invoice_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, ref)
);
CREATE INDEX IF NOT EXISTS end_user_usage_events_user_time
    ON public.end_user_usage_events (project_id, end_user_id, environment, occurred_at);
CREATE INDEX IF NOT EXISTS end_user_usage_events_project_time
    ON public.end_user_usage_events (project_id, environment, occurred_at);
ALTER TABLE public.end_user_usage_events ENABLE ROW LEVEL SECURITY;

-- ── Alerts sent for alert_only plans: once per customer, limit and period ───
CREATE TABLE IF NOT EXISTS public.end_user_alerts (
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    end_user_id uuid NOT NULL REFERENCES public.end_users(id) ON DELETE CASCADE,
    reason text NOT NULL,
    period_start date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (end_user_id, reason, period_start)
);
ALTER TABLE public.end_user_alerts ENABLE ROW LEVEL SECURITY;

-- ── Invoices: currency, exact periods, payment ──────────────────────────────
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'USD';
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS environment text NOT NULL DEFAULT 'production';
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS subtotal numeric(24,4) NOT NULL DEFAULT 0;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS total numeric(24,4) NOT NULL DEFAULT 0;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS period_start_at timestamptz;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS period_end_at timestamptz;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS payment_provider text;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS payment_reference text;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS payment_url text;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE public.end_user_invoices ADD COLUMN IF NOT EXISTS fee_charged_usd numeric(24,8);
ALTER TABLE public.end_user_invoices ALTER COLUMN subtotal_usd TYPE numeric(24,4);
ALTER TABLE public.end_user_invoices ALTER COLUMN markup_usd TYPE numeric(24,4);
ALTER TABLE public.end_user_invoices ALTER COLUMN total_usd TYPE numeric(24,4);
UPDATE public.end_user_invoices SET total = total_usd, subtotal = subtotal_usd WHERE total = 0 AND total_usd <> 0;
-- Old invoices named an inclusive last day; the new ones an exclusive end.
UPDATE public.end_user_invoices
   SET period_start_at = period_start::timestamp AT TIME ZONE 'UTC',
       period_end_at = (period_end + 1)::timestamp AT TIME ZONE 'UTC'
 WHERE period_start_at IS NULL;
ALTER TABLE public.end_user_invoices DROP CONSTRAINT IF EXISTS end_user_invoices_status_check;
ALTER TABLE public.end_user_invoices ADD CONSTRAINT end_user_invoices_status_check
    CHECK (status IN ('draft', 'sent', 'paid', 'void', 'overdue', 'uncollectible'));
CREATE INDEX IF NOT EXISTS end_user_invoices_payment_ref
    ON public.end_user_invoices (payment_reference) WHERE payment_reference IS NOT NULL;

-- Payment rails other than Stripe Connect: the project's own Paystack or
-- Flutterwave key, encrypted by the app (lib/encryption.ts).
CREATE TABLE IF NOT EXISTS public.end_user_payment_accounts (
    project_id uuid PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('paystack', 'flutterwave')),
    encrypted_key text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('live', 'test')),
    currency text NOT NULL,
    connected_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.end_user_payment_accounts ENABLE ROW LEVEL SECURITY;

-- Stripe disconnects were written as 'disconnected', which this check refused.
ALTER TABLE public.stripe_connect_accounts DROP CONSTRAINT IF EXISTS stripe_connect_accounts_status_check;
ALTER TABLE public.stripe_connect_accounts ADD CONSTRAINT stripe_connect_accounts_status_check
    CHECK (status IN ('pending', 'active', 'restricted', 'disabled', 'disconnected'));

-- ── The plan that applies to a customer ─────────────────────────────────────
-- Their own plan, else the project's default plan (projects.default_rate_plan_id,
-- then a plan marked is_default). NULL when there is none.
CREATE OR REPLACE FUNCTION public.end_user_rate_plan(p_project_id uuid, p_rate_plan_id uuid)
RETURNS public.rate_plans
LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_plan public.rate_plans;
BEGIN
    IF p_rate_plan_id IS NOT NULL THEN
        SELECT * INTO v_plan FROM public.rate_plans
         WHERE id = p_rate_plan_id AND project_id = p_project_id AND is_active;
        IF FOUND THEN RETURN v_plan; END IF;
    END IF;
    SELECT rp.* INTO v_plan FROM public.projects p
      JOIN public.rate_plans rp ON rp.id = p.default_rate_plan_id
     WHERE p.id = p_project_id AND rp.is_active;
    IF FOUND THEN RETURN v_plan; END IF;
    SELECT * INTO v_plan FROM public.rate_plans
     WHERE project_id = p_project_id AND is_default AND is_active
     ORDER BY priority DESC, created_at LIMIT 1;
    IF FOUND THEN RETURN v_plan; END IF;
    RETURN NULL;
END;
$$;

-- ── Quota check ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.check_end_user_quota(
    p_project_id uuid,
    p_external_user_id text,
    p_environment text DEFAULT 'production'
)
RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_env text := CASE WHEN p_environment = 'test' THEN 'test' ELSE 'production' END;
    v_user public.end_users;
    v_plan public.rate_plans;
    v_markup numeric;
    v_today date := (now() AT TIME ZONE 'UTC')::date;
    v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
    v_d_tokens bigint := 0; v_d_requests bigint := 0; v_d_charge numeric := 0;
    v_m_tokens bigint := 0; v_m_requests bigint := 0; v_m_charge numeric := 0;
    v_minute integer := 0;
    v_oldest timestamptz;
    v_reason text;
    v_period date;
    v_retry integer;
    v_end_of_day integer := GREATEST(1, ceil(extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') - (now() AT TIME ZONE 'UTC')))::integer);
    v_end_of_month integer := GREATEST(1, ceil(extract(epoch FROM (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') - (now() AT TIME ZONE 'UTC')))::integer);
    v_base jsonb;
BEGIN
    SELECT * INTO v_user FROM public.end_users
     WHERE project_id = p_project_id AND external_id = p_external_user_id;

    IF FOUND AND v_user.is_blocked THEN
        RETURN jsonb_build_object('allowed', false, 'reason', 'user_blocked', 'is_new_user', false,
            'end_user_id', v_user.id, 'retry_after_seconds', NULL);
    END IF;

    v_plan := public.end_user_rate_plan(p_project_id, CASE WHEN v_user.id IS NULL THEN NULL ELSE v_user.rate_plan_id END);
    SELECT COALESCE(v_plan.markup_percentage, p.customer_markup_percentage, 0) INTO v_markup
      FROM public.projects p WHERE p.id = p_project_id;

    v_base := jsonb_build_object(
        'is_new_user', v_user.id IS NULL,
        'end_user_id', v_user.id,
        'rate_plan', v_plan.name,
        'rate_plan_id', v_plan.id,
        'overage_action', COALESCE(v_plan.overage_action, 'block'),
        'markup_percentage', COALESCE(v_markup, 0),
        'flat_rate_per_request', v_plan.flat_rate_per_request,
        'allowed_models', v_plan.allowed_models,
        'currency', COALESCE(v_plan.currency, 'USD'),
        'pricing_model', COALESCE(v_plan.pricing_model, 'flat'),
        'daily_tokens_limit', v_plan.daily_token_limit,
        'monthly_tokens_limit', v_plan.monthly_token_limit,
        'daily_requests_limit', v_plan.daily_request_limit,
        'monthly_requests_limit', v_plan.monthly_request_limit,
        'requests_per_minute_limit', v_plan.requests_per_minute,
        'daily_spend_limit', v_plan.daily_cost_limit_usd,
        'monthly_spend_limit', v_plan.monthly_cost_limit_usd
    );

    IF v_user.id IS NULL OR v_plan.id IS NULL THEN
        RETURN v_base || jsonb_build_object('allowed', true,
            'reason', CASE WHEN v_user.id IS NULL THEN 'new_user' ELSE 'no_rate_plan' END,
            'daily_tokens_used', 0, 'monthly_tokens_used', 0, 'daily_requests_used', 0,
            'monthly_requests_used', 0, 'requests_per_minute_used', 0,
            'daily_spend', 0, 'monthly_spend', 0, 'retry_after_seconds', NULL);
    END IF;

    SELECT COALESCE(sum(total_tokens), 0), COALESCE(sum(total_requests), 0),
           COALESCE(sum(customer_charge) FILTER (WHERE currency = v_plan.currency), 0)
      INTO v_d_tokens, v_d_requests, v_d_charge
      FROM public.end_user_usage
     WHERE end_user_id = v_user.id AND environment = v_env AND period_type = 'daily' AND period_start = v_today;
    SELECT COALESCE(sum(total_tokens), 0), COALESCE(sum(total_requests), 0),
           COALESCE(sum(customer_charge) FILTER (WHERE currency = v_plan.currency), 0)
      INTO v_m_tokens, v_m_requests, v_m_charge
      FROM public.end_user_usage
     WHERE end_user_id = v_user.id AND environment = v_env AND period_type = 'monthly' AND period_start = v_month;

    IF v_plan.requests_per_minute IS NOT NULL THEN
        SELECT count(*)::integer, min(occurred_at) INTO v_minute, v_oldest
          FROM public.end_user_usage_events
         WHERE project_id = p_project_id AND end_user_id = v_user.id AND environment = v_env
           AND kind <> 'platform' AND occurred_at >= now() - interval '60 seconds';
    END IF;

    IF v_plan.requests_per_minute IS NOT NULL AND v_minute >= v_plan.requests_per_minute THEN
        v_reason := 'requests_per_minute_exceeded'; v_period := v_today;
        v_retry := GREATEST(1, COALESCE(ceil(extract(epoch FROM (v_oldest + interval '60 seconds') - now()))::integer, 60));
    ELSIF v_plan.daily_token_limit IS NOT NULL AND v_d_tokens >= v_plan.daily_token_limit THEN
        v_reason := 'daily_token_limit_exceeded'; v_period := v_today; v_retry := v_end_of_day;
    ELSIF v_plan.monthly_token_limit IS NOT NULL AND v_m_tokens >= v_plan.monthly_token_limit THEN
        v_reason := 'monthly_token_limit_exceeded'; v_period := v_month; v_retry := v_end_of_month;
    ELSIF v_plan.daily_request_limit IS NOT NULL AND v_d_requests >= v_plan.daily_request_limit THEN
        v_reason := 'daily_request_limit_exceeded'; v_period := v_today; v_retry := v_end_of_day;
    ELSIF v_plan.monthly_request_limit IS NOT NULL AND v_m_requests >= v_plan.monthly_request_limit THEN
        v_reason := 'monthly_request_limit_exceeded'; v_period := v_month; v_retry := v_end_of_month;
    ELSIF v_plan.daily_cost_limit_usd IS NOT NULL AND v_d_charge >= v_plan.daily_cost_limit_usd THEN
        v_reason := 'daily_spend_limit_exceeded'; v_period := v_today; v_retry := v_end_of_day;
    ELSIF v_plan.monthly_cost_limit_usd IS NOT NULL AND v_m_charge >= v_plan.monthly_cost_limit_usd THEN
        v_reason := 'monthly_spend_limit_exceeded'; v_period := v_month; v_retry := v_end_of_month;
    END IF;

    v_base := v_base || jsonb_build_object(
        'daily_tokens_used', v_d_tokens, 'monthly_tokens_used', v_m_tokens,
        'daily_requests_used', v_d_requests, 'monthly_requests_used', v_m_requests,
        'requests_per_minute_used', v_minute,
        'daily_spend', v_d_charge, 'monthly_spend', v_m_charge);

    IF v_reason IS NULL THEN
        RETURN v_base || jsonb_build_object('allowed', true, 'reason', 'within_limits', 'retry_after_seconds', NULL);
    END IF;
    IF v_plan.overage_action = 'alert_only' THEN
        RETURN v_base || jsonb_build_object('allowed', true, 'reason', v_reason,
            'alert_period_start', v_period, 'retry_after_seconds', NULL);
    END IF;
    RETURN v_base || jsonb_build_object('allowed', false, 'reason', v_reason, 'retry_after_seconds', v_retry);
END;
$$;

-- ── Record and price one event ──────────────────────────────────────────────
-- p_fx: units of each non-dollar currency per dollar, e.g. {"NGN": 1500}.
CREATE OR REPLACE FUNCTION public.record_end_user_usage(
    p_project_id uuid,
    p_external_user_id text,
    p_ref text,
    p_environment text DEFAULT 'production',
    p_occurred_at timestamptz DEFAULT now(),
    p_kind text DEFAULT 'model',
    p_meter text DEFAULT NULL,
    p_model text DEFAULT NULL,
    p_prompt_tokens bigint DEFAULT 0,
    p_completion_tokens bigint DEFAULT 0,
    p_provider_cost_usd numeric DEFAULT 0,
    p_cost_basis_usd numeric DEFAULT 0,
    p_fx jsonb DEFAULT '{}'::jsonb,
    p_display_name text DEFAULT NULL,
    p_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    v_env text := CASE WHEN p_environment = 'test' THEN 'test' ELSE 'production' END;
    v_kind text := CASE WHEN p_kind IN ('model', 'platform', 'external') THEN p_kind ELSE 'model' END;
    v_at timestamptz := COALESCE(p_occurred_at, now());
    v_day date := (COALESCE(p_occurred_at, now()) AT TIME ZONE 'UTC')::date;
    v_month date := date_trunc('month', COALESCE(p_occurred_at, now()) AT TIME ZONE 'UTC')::date;
    v_user public.end_users;
    v_plan public.rate_plans;
    v_markup numeric;
    v_currency text;
    v_rate numeric;
    v_prompt bigint := GREATEST(COALESCE(p_prompt_tokens, 0), 0);
    v_completion bigint := GREATEST(COALESCE(p_completion_tokens, 0), 0);
    v_tokens bigint;
    v_provider numeric := GREATEST(COALESCE(p_provider_cost_usd, 0), 0);
    v_basis numeric := GREATEST(COALESCE(p_cost_basis_usd, 0), 0);
    v_charge numeric := 0;
    v_charge_usd numeric;
    v_mtd bigint := 0;
    v_tiers jsonb;
    v_tier jsonb;
    v_cursor bigint;
    v_left bigint;
    v_ceiling numeric;
    v_in bigint;
    v_last numeric;
    v_event_id uuid;
    v_requests integer;
BEGIN
    IF p_external_user_id IS NULL OR btrim(p_external_user_id) = '' OR p_ref IS NULL OR p_ref = '' THEN
        RETURN jsonb_build_object('recorded', false, 'reason', 'missing_user_or_ref');
    END IF;
    v_tokens := v_prompt + v_completion;

    -- The customer, locked so their month-to-date count can't race.
    INSERT INTO public.end_users (project_id, external_id, display_name, email, last_seen_at)
    VALUES (p_project_id, p_external_user_id, p_display_name, p_email, now())
    ON CONFLICT (project_id, external_id) DO UPDATE SET
        last_seen_at = now(),
        display_name = COALESCE(EXCLUDED.display_name, end_users.display_name),
        email = COALESCE(EXCLUDED.email, end_users.email);
    SELECT * INTO v_user FROM public.end_users
     WHERE project_id = p_project_id AND external_id = p_external_user_id FOR UPDATE;

    -- Already recorded: a retry, never billed twice.
    PERFORM 1 FROM public.end_user_usage_events WHERE project_id = p_project_id AND ref = p_ref;
    IF FOUND THEN
        RETURN jsonb_build_object('recorded', false, 'reason', 'duplicate', 'end_user_id', v_user.id);
    END IF;

    v_plan := public.end_user_rate_plan(p_project_id, v_user.rate_plan_id);
    SELECT COALESCE(v_plan.markup_percentage, p.customer_markup_percentage, 0) INTO v_markup
      FROM public.projects p WHERE p.id = p_project_id;
    v_currency := COALESCE(v_plan.currency, 'USD');
    v_rate := CASE WHEN v_currency = 'USD' THEN 1 ELSE NULLIF((p_fx ->> v_currency)::numeric, 0) END;
    IF v_rate IS NULL THEN
        -- Every caller passes the rate (lib/end-user-billing.ts); without it the
        -- plan's flat rate and tiers can't be priced, so refuse rather than guess.
        RAISE EXCEPTION 'record_end_user_usage: no rate for %', v_currency USING ERRCODE = '22023';
    END IF;

    v_tiers := CASE WHEN jsonb_typeof(v_plan.pricing_tiers) = 'array' THEN v_plan.pricing_tiers ELSE '[]'::jsonb END;
    IF v_kind <> 'platform' AND v_plan.pricing_model IN ('tiered', 'volume') AND jsonb_array_length(v_tiers) > 0 THEN
        SELECT COALESCE(sum(total_tokens), 0) INTO v_mtd FROM public.end_user_usage
         WHERE end_user_id = v_user.id AND environment = v_env AND period_type = 'monthly' AND period_start = v_month;
        IF v_plan.pricing_model = 'tiered' THEN
            -- Graduated: each token at the rate of the tier it falls in.
            v_cursor := v_mtd; v_left := v_tokens;
            FOR v_tier IN SELECT t FROM jsonb_array_elements(v_tiers) t
                          ORDER BY COALESCE((t ->> 'up_to')::numeric, 'Infinity'::numeric) LOOP
                v_last := COALESCE((v_tier ->> 'unit_amount')::numeric, 0);
                EXIT WHEN v_left <= 0;
                v_ceiling := COALESCE((v_tier ->> 'up_to')::numeric, 'Infinity'::numeric);
                CONTINUE WHEN v_cursor >= v_ceiling;
                v_in := LEAST(v_left::numeric, v_ceiling - v_cursor)::bigint;
                v_charge := v_charge + v_in * v_last;
                v_cursor := v_cursor + v_in; v_left := v_left - v_in;
            END LOOP;
            -- Past the last ceiling: the last tier's rate, never free.
            IF v_left > 0 THEN v_charge := v_charge + v_left * COALESCE(v_last, 0); END IF;
        ELSE
            -- Volume: every token at the rate of the tier the month reaches.
            SELECT COALESCE((t ->> 'unit_amount')::numeric, 0) INTO v_last
              FROM jsonb_array_elements(v_tiers) t
             WHERE (t ->> 'up_to') IS NULL OR (t ->> 'up_to')::numeric >= v_mtd + v_tokens
             ORDER BY COALESCE((t ->> 'up_to')::numeric, 'Infinity'::numeric) LIMIT 1;
            IF v_last IS NULL THEN
                SELECT COALESCE((t ->> 'unit_amount')::numeric, 0) INTO v_last
                  FROM jsonb_array_elements(v_tiers) t
                 ORDER BY COALESCE((t ->> 'up_to')::numeric, 'Infinity'::numeric) DESC LIMIT 1;
            END IF;
            v_charge := v_tokens * COALESCE(v_last, 0);
        END IF;
    ELSE
        v_charge := v_basis * v_rate * (1 + COALESCE(v_markup, 0) / 100);
    END IF;
    -- The flat rate is per request: model calls and reported events, not platform meters.
    IF v_kind <> 'platform' THEN
        v_charge := v_charge + COALESCE(v_plan.flat_rate_per_request, 0);
    END IF;
    v_charge := round(GREATEST(v_charge, 0), 6);
    v_charge_usd := v_charge / v_rate;
    v_requests := CASE WHEN v_kind = 'platform' THEN 0 ELSE 1 END;

    INSERT INTO public.end_user_usage_events (project_id, end_user_id, environment, ref, occurred_at, kind,
        meter, model, prompt_tokens, completion_tokens, total_tokens, provider_cost_usd, cost_basis_usd,
        currency, charge, charge_usd, rate_plan_id)
    VALUES (p_project_id, v_user.id, v_env, p_ref, v_at, v_kind, p_meter, p_model, v_prompt, v_completion,
        v_tokens, v_provider, v_basis, v_currency, v_charge, v_charge_usd, v_plan.id)
    ON CONFLICT (project_id, ref) DO NOTHING
    RETURNING id INTO v_event_id;
    IF v_event_id IS NULL THEN
        RETURN jsonb_build_object('recorded', false, 'reason', 'duplicate', 'end_user_id', v_user.id);
    END IF;

    INSERT INTO public.end_user_usage AS u (project_id, end_user_id, environment, period_type, period_start, currency,
        total_requests, total_tokens, prompt_tokens, completion_tokens, total_cost_usd, provider_cost_usd,
        cost_basis_usd, customer_charge, customer_charge_usd, updated_at)
    VALUES
        (p_project_id, v_user.id, v_env, 'daily', v_day, v_currency, v_requests, v_tokens, v_prompt, v_completion,
         v_provider, v_provider, v_basis, v_charge, v_charge_usd, now()),
        (p_project_id, v_user.id, v_env, 'monthly', v_month, v_currency, v_requests, v_tokens, v_prompt, v_completion,
         v_provider, v_provider, v_basis, v_charge, v_charge_usd, now())
    ON CONFLICT (end_user_id, environment, period_type, period_start, currency) DO UPDATE SET
        total_requests = u.total_requests + EXCLUDED.total_requests,
        total_tokens = u.total_tokens + EXCLUDED.total_tokens,
        prompt_tokens = COALESCE(u.prompt_tokens, 0) + EXCLUDED.prompt_tokens,
        completion_tokens = COALESCE(u.completion_tokens, 0) + EXCLUDED.completion_tokens,
        total_cost_usd = COALESCE(u.total_cost_usd, 0) + EXCLUDED.total_cost_usd,
        provider_cost_usd = COALESCE(u.provider_cost_usd, 0) + EXCLUDED.provider_cost_usd,
        cost_basis_usd = u.cost_basis_usd + EXCLUDED.cost_basis_usd,
        customer_charge = u.customer_charge + EXCLUDED.customer_charge,
        customer_charge_usd = COALESCE(u.customer_charge_usd, 0) + EXCLUDED.customer_charge_usd,
        updated_at = now();

    RETURN jsonb_build_object('recorded', true, 'end_user_id', v_user.id, 'event_id', v_event_id,
        'currency', v_currency, 'charge', v_charge, 'charge_usd', v_charge_usd);
END;
$$;

-- Only the server may call these: through PostgREST anyone could otherwise
-- read another project's limits or write usage onto its customers.
REVOKE ALL ON FUNCTION public.end_user_rate_plan(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_end_user_quota(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_end_user_usage(uuid, text, text, text, timestamptz, text, text, text, bigint, bigint, numeric, numeric, jsonb, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.end_user_usage_events, public.end_user_alerts, public.end_user_payment_accounts FROM anon, authenticated;
DO $$
BEGIN
    -- The old writer, kept for code still running during a deploy, locked the same way.
    IF to_regprocedure('public.increment_end_user_usage(uuid,text,bigint,bigint,numeric,numeric,numeric,numeric,text,text,text,text)') IS NOT NULL THEN
        REVOKE ALL ON FUNCTION public.increment_end_user_usage(uuid,text,bigint,bigint,numeric,numeric,numeric,numeric,text,text,text,text) FROM PUBLIC, anon, authenticated;
    END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.end_user_rate_plan(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_end_user_quota(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_end_user_usage(uuid, text, text, text, timestamptz, text, text, text, bigint, bigint, numeric, numeric, jsonb, text, text) TO service_role;
GRANT ALL ON public.end_user_usage_events, public.end_user_alerts, public.end_user_payment_accounts TO service_role;

-- ── Invoicing from the ledger ───────────────────────────────────────────────
-- An invoice takes the customer's production events before p_end that are on
-- no invoice yet, in one currency, and marks them with its id. Mostly that is
-- [p_start, p_end); anything earlier that was recorded late (a retried
-- write) or released by a void rolls into it rather than being lost. Usage
-- can't be billed twice however the periods are chosen; voiding an invoice
-- releases its events (release_end_user_invoice). NULL when there is nothing
-- to bill.
CREATE OR REPLACE FUNCTION public.claim_end_user_invoice(
    p_project_id uuid,
    p_end_user_id uuid,
    p_currency text,
    p_start timestamptz,
    p_end timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    v_requests bigint; v_tokens bigint; v_total numeric; v_total_usd numeric; v_basis numeric;
    v_lines jsonb;
    v_invoice_id uuid;
BEGIN
    IF p_end <= p_start THEN RAISE EXCEPTION 'claim_end_user_invoice: empty period' USING ERRCODE = '22023'; END IF;

    PERFORM 1 FROM public.end_user_usage_events
     WHERE project_id = p_project_id AND end_user_id = p_end_user_id AND environment = 'production'
       AND currency = p_currency AND invoice_id IS NULL AND occurred_at < p_end
       FOR UPDATE;

    SELECT count(*) FILTER (WHERE kind <> 'platform'), COALESCE(sum(total_tokens), 0),
           COALESCE(sum(charge), 0), COALESCE(sum(charge_usd), 0), COALESCE(sum(cost_basis_usd), 0)
      INTO v_requests, v_tokens, v_total, v_total_usd, v_basis
      FROM public.end_user_usage_events
     WHERE project_id = p_project_id AND end_user_id = p_end_user_id AND environment = 'production'
       AND currency = p_currency AND invoice_id IS NULL AND occurred_at < p_end;

    IF round(v_total, 2) <= 0 THEN RETURN NULL; END IF;

    -- One line per kind of usage: model calls, then each platform meter.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('item', item, 'quantity', quantity, 'tokens', tokens, 'amount', round(amount, 2)) ORDER BY amount DESC), '[]'::jsonb)
      INTO v_lines
      FROM (
        SELECT CASE WHEN kind = 'platform' THEN COALESCE(meter, 'platform') ELSE 'requests' END AS item,
               count(*) AS quantity, COALESCE(sum(total_tokens), 0) AS tokens, sum(charge) AS amount
          FROM public.end_user_usage_events
         WHERE project_id = p_project_id AND end_user_id = p_end_user_id AND environment = 'production'
           AND currency = p_currency AND invoice_id IS NULL AND occurred_at < p_end
         GROUP BY 1
      ) l;

    INSERT INTO public.end_user_invoices (project_id, end_user_id, period_start, period_end, period_start_at, period_end_at,
        currency, environment, status, total_requests, total_tokens, subtotal, total, subtotal_usd, markup_usd, total_usd, line_items)
    VALUES (p_project_id, p_end_user_id, (p_start AT TIME ZONE 'UTC')::date, ((p_end AT TIME ZONE 'UTC') - interval '1 microsecond')::date,
        p_start, p_end, p_currency, 'production', 'draft', v_requests, v_tokens, round(v_total, 2), round(v_total, 2),
        round(v_basis, 4), round(v_total_usd - v_basis, 4), round(v_total_usd, 4), v_lines)
    RETURNING id INTO v_invoice_id;

    UPDATE public.end_user_usage_events SET invoice_id = v_invoice_id
     WHERE project_id = p_project_id AND end_user_id = p_end_user_id AND environment = 'production'
       AND currency = p_currency AND invoice_id IS NULL AND occurred_at < p_end;

    RETURN jsonb_build_object('invoice_id', v_invoice_id, 'total', round(v_total, 2), 'currency', p_currency,
        'requests', v_requests, 'tokens', v_tokens, 'line_items', v_lines);
END;
$$;

-- Void an invoice. p_release puts its usage back to be billed again; leave it
-- false when the invoice's payment link can't be cancelled (Paystack,
-- Flutterwave), so a customer who still pays it isn't billed twice.
DROP FUNCTION IF EXISTS public.release_end_user_invoice(uuid);
CREATE OR REPLACE FUNCTION public.release_end_user_invoice(p_invoice_id uuid, p_release boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.end_user_invoices SET status = 'void', voided_at = now() WHERE id = p_invoice_id AND status <> 'paid';
    IF FOUND AND p_release THEN
        UPDATE public.end_user_usage_events SET invoice_id = NULL WHERE invoice_id = p_invoice_id;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_end_user_invoice(uuid, uuid, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
-- Who has usage to invoice up to p_end, and in which currencies.
CREATE OR REPLACE FUNCTION public.end_user_invoice_candidates(p_project_id uuid, p_end timestamptz, p_end_user_ids uuid[] DEFAULT NULL)
RETURNS TABLE (end_user_id uuid, currency text)
LANGUAGE sql STABLE AS $$
    SELECT DISTINCT e.end_user_id, e.currency
      FROM public.end_user_usage_events e
     WHERE e.project_id = p_project_id AND e.environment = 'production' AND e.invoice_id IS NULL
       AND e.occurred_at < p_end
       AND (p_end_user_ids IS NULL OR e.end_user_id = ANY (p_end_user_ids));
$$;
REVOKE ALL ON FUNCTION public.end_user_invoice_candidates(uuid, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_user_invoice_candidates(uuid, timestamptz, uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.release_end_user_invoice(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_end_user_invoice(uuid, uuid, text, timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_end_user_invoice(uuid, boolean) TO service_role;
CREATE INDEX IF NOT EXISTS end_user_usage_events_uninvoiced
    ON public.end_user_usage_events (project_id, end_user_id, currency, occurred_at) WHERE invoice_id IS NULL;

-- ── Runs remember their key's environment ───────────────────────────────────
-- So a run started with a test key bills its customer as test usage (never
-- invoiced), like every other call made with that key. Scheduled runs are
-- production.
DO $$ BEGIN
    IF to_regclass('public.embedded_runs') IS NOT NULL THEN
        ALTER TABLE public.embedded_runs ADD COLUMN IF NOT EXISTS environment text NOT NULL DEFAULT 'production';
        BEGIN
            ALTER TABLE public.embedded_runs ADD CONSTRAINT embedded_runs_environment_check CHECK (environment IN ('production', 'test'));
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;
