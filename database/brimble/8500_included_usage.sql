-- Included usage on paid plans, which service each usage charge was for, and
-- the organization's own monthly spending cap.
--
-- A Pro (or legacy Team) organization gets a fixed amount of usage each month
-- before its credits are touched (docs: usage billing design, 2026-12-13). The
-- month runs on Africa/Lagos time and the allowance does not roll over.
--
-- charge_organization_usage replaces charge_organization_credits for usage:
-- it takes the charge from the month's included usage first, then from the
-- credit balance (which may go negative by any shortfall, as before), and
-- records the service the charge was for. The old function stays for the
-- code that still calls it during a deploy.
--
-- Spending cap: spending_cap_usd (NULL = none) bounds what an organization
-- pays beyond its included usage in a month. Each charge adds to that month's
-- spend and reports the alert level it crossed (50, 80 or 100 percent), once
-- per level per month, so the caller sends one email and webhook per level.

ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS included_usage_period text;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS included_usage_used_usd numeric NOT NULL DEFAULT 0;

ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS spending_cap_usd numeric;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS usage_spend_period text;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS usage_spend_usd numeric NOT NULL DEFAULT 0;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS spending_cap_alerted_pct integer NOT NULL DEFAULT 0;

ALTER TABLE public.credit_transactions ADD COLUMN IF NOT EXISTS service text;
ALTER TABLE public.credit_transactions ADD COLUMN IF NOT EXISTS included_usd numeric NOT NULL DEFAULT 0;

-- The monthly allowance by plan. Keep in step with INCLUDED_USAGE_USD in lib/entitlements.ts.
CREATE OR REPLACE FUNCTION public.included_usage_allowance_usd(p_tier text)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE WHEN p_tier IN ('pro', 'team') THEN 5::numeric ELSE 0::numeric END;
$$;

CREATE OR REPLACE FUNCTION public.included_usage_current_period()
RETURNS text
LANGUAGE sql
STABLE
AS $$
    SELECT to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYYY-MM');
$$;

-- What is left of this month's included usage.
CREATE OR REPLACE FUNCTION public.included_usage_remaining(p_org_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT GREATEST(
        0,
        included_usage_allowance_usd(o.subscription_tier)
          - CASE WHEN o.included_usage_period = included_usage_current_period()
                 THEN COALESCE(o.included_usage_used_usd, 0) ELSE 0 END
    )
    FROM public.organizations o
    WHERE o.id = p_org_id;
$$;

CREATE OR REPLACE FUNCTION public.charge_organization_usage(
    p_org_id        uuid,
    p_amount        numeric,
    p_description   text,
    p_reference_id  text DEFAULT NULL,
    p_metadata      jsonb DEFAULT '{}'::jsonb,
    p_service       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_before    numeric;
    v_after     numeric;
    v_tier      text;
    v_period    text;
    v_used      numeric;
    v_now       text := included_usage_current_period();
    v_included  numeric;
    v_credits   numeric;
    v_shortfall numeric;
    v_cap       numeric;
    v_spend_period text;
    v_spend     numeric;
    v_alerted   integer;
    v_pct       numeric;
    v_alert     integer := NULL;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('success', true, 'charged', 0);
    END IF;

    -- Serialize charges per organization.
    SELECT credits_balance, subscription_tier, included_usage_period, included_usage_used_usd,
           spending_cap_usd, usage_spend_period, usage_spend_usd, spending_cap_alerted_pct
    INTO v_before, v_tier, v_period, v_used,
         v_cap, v_spend_period, v_spend, v_alerted
    FROM public.organizations
    WHERE id = p_org_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Organization not found');
    END IF;

    -- Already charged for this request: charge nothing.
    IF p_reference_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.credit_transactions
        WHERE organization_id = p_org_id
          AND transaction_type = 'usage'
          AND reference_id = p_reference_id
    ) THEN
        RETURN jsonb_build_object('success', true, 'duplicate', true, 'new_balance', v_before);
    END IF;

    IF v_period IS DISTINCT FROM v_now THEN
        v_used := 0;
    END IF;
    v_used := COALESCE(v_used, 0);

    v_included := LEAST(p_amount, GREATEST(0, included_usage_allowance_usd(v_tier) - v_used));
    v_credits := p_amount - v_included;

    v_before := COALESCE(v_before, 0);
    v_after := v_before - v_credits;
    v_shortfall := GREATEST(0, v_credits - GREATEST(v_before, 0));

    -- What the organization pays beyond its included usage this month.
    IF v_spend_period IS DISTINCT FROM v_now THEN
        v_spend := 0;
        v_alerted := 0;
    END IF;
    v_spend := COALESCE(v_spend, 0) + v_credits;
    v_alerted := COALESCE(v_alerted, 0);
    IF v_cap IS NOT NULL AND v_cap > 0 THEN
        v_pct := v_spend / v_cap * 100;
        v_alert := CASE
            WHEN v_pct >= 100 AND v_alerted < 100 THEN 100
            WHEN v_pct >= 80 AND v_alerted < 80 THEN 80
            WHEN v_pct >= 50 AND v_alerted < 50 THEN 50
            ELSE NULL END;
    END IF;

    UPDATE public.organizations
    SET credits_balance = v_after,
        credits_updated_at = CASE WHEN v_credits > 0 THEN now() ELSE credits_updated_at END,
        included_usage_period = v_now,
        included_usage_used_usd = v_used + v_included,
        usage_spend_period = v_now,
        usage_spend_usd = v_spend,
        spending_cap_alerted_pct = GREATEST(v_alerted, COALESCE(v_alert, 0))
    WHERE id = p_org_id;

    INSERT INTO public.credit_transactions (
        organization_id, amount, transaction_type, description, reference_id,
        balance_before, balance_after, metadata, service, included_usd
    ) VALUES (
        p_org_id, -p_amount, 'usage', p_description, p_reference_id,
        v_before, v_after,
        COALESCE(p_metadata, '{}'::jsonb)
            || CASE WHEN v_shortfall > 0 THEN jsonb_build_object('shortfall_usd', v_shortfall) ELSE '{}'::jsonb END,
        p_service, v_included
    );

    RETURN jsonb_build_object(
        'success', true,
        'new_balance', v_after,
        'included', v_included,
        'shortfall', v_shortfall,
        'period', v_now,
        'spend_usd', v_spend,
        'spending_cap_usd', v_cap,
        'cap_reached', v_cap IS NOT NULL AND v_cap > 0 AND v_spend >= v_cap,
        'alert_pct', v_alert
    );
END;
$$;

-- Set (or clear, with NULL) the organization's monthly spending cap. The
-- alert levels re-arm against the new cap: levels this month's spend has
-- already passed stay sent, higher ones will fire.
CREATE OR REPLACE FUNCTION public.set_spending_cap(p_org_id uuid, p_cap_usd numeric)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_spend numeric;
    v_pct   numeric;
BEGIN
    IF p_cap_usd IS NOT NULL AND p_cap_usd <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Cap must be above zero');
    END IF;
    SELECT CASE WHEN usage_spend_period = included_usage_current_period() THEN COALESCE(usage_spend_usd, 0) ELSE 0 END
    INTO v_spend
    FROM public.organizations WHERE id = p_org_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Organization not found');
    END IF;
    v_pct := CASE WHEN p_cap_usd IS NULL THEN 0 ELSE v_spend / p_cap_usd * 100 END;
    UPDATE public.organizations
    SET spending_cap_usd = p_cap_usd,
        usage_spend_period = included_usage_current_period(),
        usage_spend_usd = v_spend,
        spending_cap_alerted_pct = CASE WHEN v_pct >= 100 THEN 100 WHEN v_pct >= 80 THEN 80 WHEN v_pct >= 50 THEN 50 ELSE 0 END
    WHERE id = p_org_id;
    RETURN jsonb_build_object(
        'success', true,
        'spending_cap_usd', p_cap_usd,
        'spend_usd', v_spend,
        'cap_reached', p_cap_usd IS NOT NULL AND v_spend >= p_cap_usd
    );
END;
$$;

REVOKE ALL ON FUNCTION public.included_usage_remaining(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.included_usage_remaining(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.charge_organization_usage(uuid, numeric, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.charge_organization_usage(uuid, numeric, text, text, jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.set_spending_cap(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_spending_cap(uuid, numeric) TO service_role;
