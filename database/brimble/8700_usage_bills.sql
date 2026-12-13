-- Billing afterwards: bills for usage beyond included usage and credits,
-- charged to the organization's saved card (docs: usage billing design,
-- 2026-12-13). Pro only, opt in (set_postpaid). Usage adds to
-- organizations.unbilled_usage_usd (8500); a bill moves it onto usage_bills:
--
--   * at the end of each billing period (the renewal day), when $5 or more is
--     unbilled; less rolls into the next period;
--   * early, once unbilled usage reaches 80% of the credit limit;
--   * finally, when billing afterwards is turned off or the plan ends.
--
-- lib/billing/usage-bills.ts charges each bill through Bachs (/v1/charges; Bachs
-- adds its card fee on top), and settles it from the payment's outcome.
-- Credit limit: $50 to start, $250 after a paid bill, $1,000 after three months
-- of bills paid with no failure. Failed payments retry on days 1, 3 and 5
-- (insufficient funds), and pause billing afterwards after 7 days unpaid.

ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS last_billed_period_key text;

CREATE SEQUENCE IF NOT EXISTS public.usage_bill_number_seq START 1001;

CREATE TABLE IF NOT EXISTS public.usage_bills (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    number            text NOT NULL UNIQUE,
    kind              text NOT NULL CHECK (kind IN ('period', 'early', 'final')),
    period_key        text,
    period_starts     timestamptz,
    period_ends       timestamptz,
    usage_usd         numeric NOT NULL CHECK (usage_usd > 0),
    currency          text NOT NULL DEFAULT 'USD',
    fx_rate           numeric NOT NULL DEFAULT 1,
    amount            numeric,
    charged_amount    numeric,
    status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'processing', 'paid', 'failed', 'void')),
    bachs_payment_id  text,
    payment_method_id text,
    attempts          integer NOT NULL DEFAULT 0,
    next_attempt_at   timestamptz,
    failure_code      text,
    failure_message   text,
    failed_at         timestamptz,
    lines             jsonb NOT NULL DEFAULT '[]'::jsonb,
    notified          jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at        timestamptz NOT NULL DEFAULT now(),
    paid_at           timestamptz,
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_bills_org_idx ON public.usage_bills (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS usage_bills_due_idx ON public.usage_bills (status, next_attempt_at);
CREATE UNIQUE INDEX IF NOT EXISTS usage_bills_payment_idx ON public.usage_bills (bachs_payment_id) WHERE bachs_payment_id IS NOT NULL;
ALTER TABLE public.usage_bills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.usage_bills FROM anon, authenticated;
GRANT ALL ON TABLE public.usage_bills TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.usage_bill_number_seq TO service_role;

-- Turn billing afterwards on (Pro or Team with a saved card) or off. Turning it
-- off leaves any unbilled usage for a final bill.
CREATE OR REPLACE FUNCTION public.set_postpaid(p_org_id uuid, p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    o     public.organizations%ROWTYPE;
    v_key text;
BEGIN
    SELECT * INTO o FROM public.organizations WHERE id = p_org_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'not_found');
    END IF;
    IF p_enabled THEN
        IF o.subscription_tier NOT IN ('pro', 'team') THEN
            RETURN jsonb_build_object('success', false, 'error_code', 'plan_required');
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM public.billing_accounts
            WHERE organization_id = p_org_id AND default_payment_method_id IS NOT NULL
        ) THEN
            RETURN jsonb_build_object('success', false, 'error_code', 'card_required');
        END IF;
        SELECT period_key INTO v_key FROM billing_period(o.billing_anchor_at, now());
        UPDATE public.organizations
        SET postpaid_enabled = true,
            postpaid_enabled_at = COALESCE(postpaid_enabled_at, now()),
            -- The period it's turned on in is billed at its end, not straight away.
            last_billed_period_key = COALESCE(last_billed_period_key, v_key)
        WHERE id = p_org_id;
    ELSE
        UPDATE public.organizations SET postpaid_enabled = false WHERE id = p_org_id;
    END IF;
    RETURN jsonb_build_object('success', true, 'postpaid_enabled', p_enabled);
END;
$$;

-- Move the organization's unbilled usage onto a new bill. At most one bill is
-- open or being charged at a time: asking again returns it. A period bill under
-- p_min_usd is skipped (the usage rolls into the next period).
CREATE OR REPLACE FUNCTION public.create_usage_bill(p_org_id uuid, p_kind text, p_min_usd numeric DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    o        public.organizations%ROWTYPE;
    v_open   public.usage_bills%ROWTYPE;
    v_from   timestamptz;
    v_to     timestamptz;
    v_key    text;
    v_amount numeric;
    v_lines  jsonb;
    v_bill   public.usage_bills%ROWTYPE;
BEGIN
    SELECT * INTO o FROM public.organizations WHERE id = p_org_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'not_found');
    END IF;

    SELECT * INTO v_open FROM public.usage_bills
    WHERE organization_id = p_org_id AND status IN ('open', 'processing')
    ORDER BY created_at DESC LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object('success', true, 'existing', true, 'bill_id', v_open.id);
    END IF;

    v_amount := round(COALESCE(o.unbilled_usage_usd, 0), 2);
    IF v_amount <= 0 OR (p_kind = 'period' AND v_amount < COALESCE(p_min_usd, 0)) THEN
        RETURN jsonb_build_object('success', true, 'skipped', CASE WHEN v_amount <= 0 THEN 'nothing_unbilled' ELSE 'below_minimum' END, 'unbilled_usd', v_amount);
    END IF;

    -- A period bill covers the period that just ended; the others the current one.
    IF p_kind = 'period' THEN
        SELECT starts, ends, period_key INTO v_from, v_to, v_key FROM billing_period(o.billing_anchor_at, now() - interval '1 day');
    ELSE
        SELECT starts, ends, period_key INTO v_from, v_to, v_key FROM billing_period(o.billing_anchor_at, now());
    END IF;

    -- What the period used, by category, for the invoice.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('category', category, 'amount_usd', amount, 'included_usd', included) ORDER BY amount DESC), '[]'::jsonb)
    INTO v_lines
    FROM (
        SELECT category, round(SUM(amount_usd), 2) AS amount, round(SUM(included_usd), 2) AS included
        FROM public.usage_rollups
        WHERE organization_id = p_org_id
          AND day >= (v_from AT TIME ZONE 'Africa/Lagos')::date
          AND day <  (v_to AT TIME ZONE 'Africa/Lagos')::date
        GROUP BY category
        HAVING SUM(amount_usd) > 0
    ) t;

    INSERT INTO public.usage_bills (organization_id, number, kind, period_key, period_starts, period_ends, usage_usd, lines)
    VALUES (p_org_id, 'CEN-U-' || nextval('public.usage_bill_number_seq'), p_kind, v_key, v_from, v_to, v_amount, v_lines)
    RETURNING * INTO v_bill;

    UPDATE public.organizations SET unbilled_usage_usd = unbilled_usage_usd - v_amount WHERE id = p_org_id;

    RETURN jsonb_build_object('success', true, 'bill_id', v_bill.id, 'number', v_bill.number, 'usage_usd', v_amount);
END;
$$;

-- Bill every organization whose billing period has turned over since its last
-- bill: a period bill at $5 or more, a final bill of any amount once billing
-- afterwards is off or the plan has ended. Returns the bills created.
CREATE OR REPLACE FUNCTION public.run_period_bills(p_min_usd numeric DEFAULT 5)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    r       record;
    v_key   text;
    v_res   jsonb;
    v_bills jsonb := '[]'::jsonb;
    v_final boolean;
BEGIN
    FOR r IN
        SELECT id, billing_anchor_at, last_billed_period_key, postpaid_enabled, subscription_tier
        FROM public.organizations
        WHERE postpaid_enabled OR unbilled_usage_usd > 0
    LOOP
        SELECT period_key INTO v_key FROM billing_period(r.billing_anchor_at, now());
        v_final := NOT r.postpaid_enabled OR r.subscription_tier NOT IN ('pro', 'team');
        IF v_final THEN
            v_res := public.create_usage_bill(r.id, 'final', 0);
        ELSIF r.last_billed_period_key IS DISTINCT FROM v_key THEN
            v_res := public.create_usage_bill(r.id, 'period', p_min_usd);
            UPDATE public.organizations SET last_billed_period_key = v_key WHERE id = r.id;
        ELSE
            CONTINUE;
        END IF;
        IF v_res->>'bill_id' IS NOT NULL AND NOT COALESCE((v_res->>'existing')::boolean, false) THEN
            v_bills := v_bills || jsonb_build_array(v_res->>'bill_id');
        END IF;
        -- A plan that has ended stops billing afterwards once its last bill exists.
        IF v_final AND r.postpaid_enabled THEN
            UPDATE public.organizations SET postpaid_enabled = false WHERE id = r.id;
        END IF;
    END LOOP;
    RETURN v_bills;
END;
$$;

-- Record a charge's outcome on its bill. Paid: clears a pause once nothing else
-- is unpaid, and raises the credit limit ($250 after a paid bill, $1,000 after
-- three months of bills paid with no failure). Failed: schedules the next try
-- (insufficient funds: days 1, 3 and 5 after the first failure; anything else
-- waits for a new card).
CREATE OR REPLACE FUNCTION public.settle_usage_bill(
    p_bill_id        uuid,
    p_status         text,
    p_payment_id     text DEFAULT NULL,
    p_charged_amount numeric DEFAULT NULL,
    p_failure_code   text DEFAULT NULL,
    p_failure_message text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    b         public.usage_bills%ROWTYPE;
    v_first   timestamptz;
    v_limit   numeric;
    v_next    timestamptz;
    v_retry   integer[] := ARRAY[1, 3, 5];
BEGIN
    SELECT * INTO b FROM public.usage_bills WHERE id = p_bill_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'not_found');
    END IF;
    IF b.status = 'paid' THEN
        RETURN jsonb_build_object('success', true, 'already_paid', true, 'organization_id', b.organization_id);
    END IF;

    IF p_status = 'paid' THEN
        UPDATE public.usage_bills
        SET status = 'paid', paid_at = now(), next_attempt_at = NULL,
            bachs_payment_id = COALESCE(p_payment_id, bachs_payment_id),
            charged_amount = COALESCE(p_charged_amount, charged_amount),
            updated_at = now()
        WHERE id = p_bill_id;

        SELECT MIN(paid_at) INTO v_first FROM public.usage_bills WHERE organization_id = b.organization_id AND status = 'paid';
        SELECT postpaid_credit_limit_usd INTO v_limit FROM public.organizations WHERE id = b.organization_id FOR UPDATE;
        IF v_first <= now() - interval '90 days' AND NOT EXISTS (
            SELECT 1 FROM public.usage_bills
            WHERE organization_id = b.organization_id AND failed_at > now() - interval '90 days'
        ) THEN
            v_limit := GREATEST(v_limit, 1000);
        ELSE
            v_limit := GREATEST(v_limit, 250);
        END IF;
        UPDATE public.organizations
        SET postpaid_credit_limit_usd = v_limit,
            postpaid_paused_at = CASE WHEN EXISTS (
                SELECT 1 FROM public.usage_bills WHERE organization_id = b.organization_id AND status = 'failed'
            ) THEN postpaid_paused_at ELSE NULL END
        WHERE id = b.organization_id;
        RETURN jsonb_build_object('success', true, 'status', 'paid', 'organization_id', b.organization_id, 'credit_limit_usd', v_limit);
    END IF;

    -- Marked before the charge is sent, so a fast webhook can't be overtaken.
    -- Returns the attempt number, which goes into the charge's reference.
    IF p_status = 'processing' THEN
        IF b.status = 'processing' THEN
            RETURN jsonb_build_object('success', false, 'error_code', 'in_progress', 'organization_id', b.organization_id);
        END IF;
        UPDATE public.usage_bills
        SET status = 'processing', attempts = attempts + 1, next_attempt_at = NULL,
            bachs_payment_id = NULL, updated_at = now()
        WHERE id = p_bill_id
        RETURNING attempts INTO b.attempts;
        RETURN jsonb_build_object('success', true, 'status', 'processing', 'attempt', b.attempts, 'organization_id', b.organization_id);
    END IF;

    -- Failed.
    v_first := COALESCE(b.failed_at, now());
    IF p_failure_code IN ('insufficient_funds', 'processing_error', 'network_error') AND b.attempts BETWEEN 1 AND array_length(v_retry, 1) THEN
        v_next := v_first + make_interval(days => v_retry[GREATEST(1, b.attempts)]);
        IF v_next <= now() THEN v_next := now() + interval '1 hour'; END IF;
    END IF;
    UPDATE public.usage_bills
    SET status = 'failed', failed_at = v_first, next_attempt_at = v_next,
        failure_code = p_failure_code, failure_message = p_failure_message,
        bachs_payment_id = COALESCE(p_payment_id, bachs_payment_id), updated_at = now()
    WHERE id = p_bill_id;
    RETURN jsonb_build_object('success', true, 'status', 'failed', 'organization_id', b.organization_id,
        'first_failure', b.failed_at IS NULL, 'next_attempt_at', v_next, 'failed_at', v_first);
END;
$$;

-- Pause billing afterwards for organizations with a bill unpaid 7 days after
-- it first failed. Returns the organizations newly paused.
CREATE OR REPLACE FUNCTION public.pause_overdue_postpaid()
RETURNS jsonb
LANGUAGE sql
SET search_path = public
AS $$
    WITH overdue AS (
        UPDATE public.organizations o
        SET postpaid_paused_at = now()
        WHERE o.postpaid_paused_at IS NULL
          AND EXISTS (
              SELECT 1 FROM public.usage_bills b
              WHERE b.organization_id = o.id AND b.status = 'failed' AND b.failed_at <= now() - interval '7 days'
          )
        RETURNING o.id
    )
    SELECT COALESCE(jsonb_agg(id), '[]'::jsonb) FROM overdue;
$$;

REVOKE ALL ON FUNCTION public.set_postpaid(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_postpaid(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.create_usage_bill(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_usage_bill(uuid, text, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.run_period_bills(numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_period_bills(numeric) TO service_role;
REVOKE ALL ON FUNCTION public.settle_usage_bill(uuid, text, text, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_usage_bill(uuid, text, text, numeric, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.pause_overdue_postpaid() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pause_overdue_postpaid() TO service_role;
