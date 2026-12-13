-- Usage billing core (docs: usage billing design, 2026-12-13).
--
-- Billing periods. An organization's period runs from its renewal day to the
-- same day next month, on Lagos time: the day of billing_anchor_at, which is
-- set when it starts a paid plan (a yearly plan bills usage monthly on that
-- day). An organization with no anchor (Free, credits only) runs on calendar
-- months. Included usage, the spending cap and the usage breakdown all count
-- by this period.
--
-- Paying for usage. A charge is taken from the period's included usage first,
-- then from prepaid credits, then:
--   * with billing afterwards on (postpaid_enabled, Pro with a saved card), the
--     rest is added to unbilled_usage_usd and billed to the card later (8700);
--   * otherwise the credit balance goes negative by the rest, as before.
--
-- Meters. Every charge names its meter (lib/billing/meters.ts) and where it
-- came from (API endpoint, project, API key, model or app), and adds itself to
-- usage_rollups: one row per organization, Lagos day, meter and source. The
-- breakdown and its CSV read the rollups, never the ledger. Usage that costs
-- nothing (calls on the customer's own keys, agent runs) is counted there too
-- through record_free_usage, without a ledger row.
--
-- Spending cap: spending_cap_usd (NULL = none) bounds what the organization
-- pays beyond included usage in a period; each charge reports the alert level
-- it crossed (50, 80, 100), once per level per period.

-- ── Columns ──────────────────────────────────────────────────────────────────

ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS billing_anchor_at timestamptz;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS usage_period_key text;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS included_usage_used_usd numeric NOT NULL DEFAULT 0;

ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS spending_cap_usd numeric;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS usage_spend_usd numeric NOT NULL DEFAULT 0;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS spending_cap_alerted_pct integer NOT NULL DEFAULT 0;

ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS postpaid_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS postpaid_enabled_at timestamptz;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS postpaid_credit_limit_usd numeric NOT NULL DEFAULT 50;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS unbilled_usage_usd numeric NOT NULL DEFAULT 0;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS postpaid_paused_at timestamptz;

ALTER TABLE public.credit_transactions ADD COLUMN IF NOT EXISTS service text;
ALTER TABLE public.credit_transactions ADD COLUMN IF NOT EXISTS meter text;
ALTER TABLE public.credit_transactions ADD COLUMN IF NOT EXISTS included_usd numeric NOT NULL DEFAULT 0;
ALTER TABLE public.credit_transactions ADD COLUMN IF NOT EXISTS billed_usd numeric NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.usage_rollups (
    organization_id uuid    NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    day             date    NOT NULL,
    meter           text    NOT NULL,
    category        text    NOT NULL,
    detail          text    NOT NULL DEFAULT '',
    endpoint        text    NOT NULL DEFAULT '',
    project_id      text    NOT NULL DEFAULT '',
    api_key_id      text    NOT NULL DEFAULT '',
    unit            text    NOT NULL DEFAULT 'requests',
    quantity        numeric NOT NULL DEFAULT 0,
    amount_usd      numeric NOT NULL DEFAULT 0,
    included_usd    numeric NOT NULL DEFAULT 0,
    events          bigint  NOT NULL DEFAULT 0,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, day, meter, detail, endpoint, project_id, api_key_id)
);
ALTER TABLE public.usage_rollups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.usage_rollups FROM anon, authenticated;
GRANT ALL ON TABLE public.usage_rollups TO service_role;

-- ── Periods ──────────────────────────────────────────────────────────────────

-- The billing period containing p_at for an anchor (NULL anchor: calendar month).
-- Mirrored by lib/billing/period.ts.
CREATE OR REPLACE FUNCTION public.billing_period(p_anchor timestamptz, p_at timestamptz DEFAULT now())
RETURNS TABLE (starts timestamptz, ends timestamptz, period_key text)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_day   int  := COALESCE(EXTRACT(day FROM p_anchor AT TIME ZONE 'Africa/Lagos')::int, 1);
    v_local date := (p_at AT TIME ZONE 'Africa/Lagos')::date;
    v_month date := date_trunc('month', v_local)::date;
    v_start date;
    v_next  date;
    v_end   date;
BEGIN
    v_start := v_month + (LEAST(v_day, EXTRACT(day FROM (v_month + interval '1 month' - interval '1 day'))::int) - 1);
    IF v_local < v_start THEN
        v_month := (v_month - interval '1 month')::date;
        v_start := v_month + (LEAST(v_day, EXTRACT(day FROM (v_month + interval '1 month' - interval '1 day'))::int) - 1);
    END IF;
    v_next := (v_month + interval '1 month')::date;
    v_end := v_next + (LEAST(v_day, EXTRACT(day FROM (v_next + interval '1 month' - interval '1 day'))::int) - 1);
    starts := v_start::timestamp AT TIME ZONE 'Africa/Lagos';
    ends := v_end::timestamp AT TIME ZONE 'Africa/Lagos';
    period_key := to_char(v_start, 'YYYY-MM-DD');
    RETURN NEXT;
END;
$$;

-- A paid plan anchors the period on the day it starts (its renewal day); the
-- anchor clears when the plan ends, unless usage is still to be billed.
CREATE OR REPLACE FUNCTION public.organizations_billing_anchor()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.subscription_tier IN ('pro', 'team') THEN
        IF NEW.billing_anchor_at IS NULL THEN
            NEW.billing_anchor_at := COALESCE(NEW.subscription_current_period_end, now());
        END IF;
    ELSIF NOT COALESCE(NEW.postpaid_enabled, false) AND COALESCE(NEW.unbilled_usage_usd, 0) = 0 THEN
        NEW.billing_anchor_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS organizations_billing_anchor ON public.organizations;
CREATE TRIGGER organizations_billing_anchor
    BEFORE INSERT OR UPDATE OF subscription_tier, subscription_current_period_end, postpaid_enabled, unbilled_usage_usd
    ON public.organizations
    FOR EACH ROW EXECUTE FUNCTION public.organizations_billing_anchor();

-- Paid organizations from before this migration: anchor on their renewal day.
UPDATE public.organizations
SET billing_anchor_at = COALESCE(subscription_current_period_end, now())
WHERE subscription_tier IN ('pro', 'team') AND billing_anchor_at IS NULL;

-- ── Allowance ────────────────────────────────────────────────────────────────

-- The period's allowance by plan. Keep in step with INCLUDED_USAGE_USD in lib/entitlements.ts.
CREATE OR REPLACE FUNCTION public.included_usage_allowance_usd(p_tier text)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE WHEN p_tier IN ('pro', 'team') THEN 5::numeric ELSE 0::numeric END;
$$;

-- What an organization may still spend beyond its credit balance right now:
-- what's left of included usage, and, with billing afterwards on and not
-- paused, what's left under its credit limit.
CREATE OR REPLACE FUNCTION public.billing_headroom(p_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    o        public.organizations%ROWTYPE;
    v_key    text;
    v_ends   timestamptz;
    v_inc    numeric;
    v_post   numeric := 0;
    v_owed   numeric := 0;
BEGIN
    SELECT * INTO o FROM public.organizations WHERE id = p_org_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    -- Bills not yet paid (usage_bills, 8700) still count against the credit limit.
    IF (o.postpaid_enabled OR COALESCE(o.unbilled_usage_usd, 0) > 0) AND to_regclass('public.usage_bills') IS NOT NULL THEN
        SELECT COALESCE(SUM(usage_usd), 0) INTO v_owed FROM public.usage_bills
        WHERE organization_id = p_org_id AND status IN ('open', 'processing', 'failed');
    END IF;
    SELECT period_key, ends INTO v_key, v_ends FROM billing_period(o.billing_anchor_at, now());
    v_inc := GREATEST(0, included_usage_allowance_usd(o.subscription_tier)
        - CASE WHEN o.usage_period_key = v_key THEN COALESCE(o.included_usage_used_usd, 0) ELSE 0 END);
    IF o.postpaid_enabled AND o.postpaid_paused_at IS NULL THEN
        v_post := GREATEST(0, COALESCE(o.postpaid_credit_limit_usd, 0) - COALESCE(o.unbilled_usage_usd, 0) - v_owed);
    END IF;
    RETURN jsonb_build_object(
        'included_remaining_usd', v_inc,
        'postpaid_headroom_usd', v_post,
        'postpaid_enabled', o.postpaid_enabled,
        'postpaid_paused', o.postpaid_paused_at IS NOT NULL,
        'unbilled_usd', COALESCE(o.unbilled_usage_usd, 0),
        'outstanding_usd', v_owed,
        'credit_limit_usd', o.postpaid_credit_limit_usd,
        'period_key', v_key,
        'period_ends', v_ends
    );
END;
$$;

-- Kept for the code that still asks for it during a deploy.
CREATE OR REPLACE FUNCTION public.included_usage_remaining(p_org_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT (billing_headroom(p_org_id)->>'included_remaining_usd')::numeric;
$$;

-- ── Rollups ──────────────────────────────────────────────────────────────────

-- Add one usage event to the day's rollup. p_usage carries the meter and its
-- source: {meter, category, detail, endpoint, project_id, api_key_id, quantity, unit}.
CREATE OR REPLACE FUNCTION public.add_usage_rollup(
    p_org_id   uuid,
    p_usage    jsonb,
    p_amount   numeric,
    p_included numeric
)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
    INSERT INTO public.usage_rollups AS r (
        organization_id, day, meter, category, detail, endpoint, project_id, api_key_id,
        unit, quantity, amount_usd, included_usd, events
    ) VALUES (
        p_org_id,
        (now() AT TIME ZONE 'Africa/Lagos')::date,
        COALESCE(NULLIF(p_usage->>'meter', ''), 'other.usage'),
        COALESCE(NULLIF(p_usage->>'category', ''), 'other'),
        LEFT(COALESCE(p_usage->>'detail', ''), 120),
        LEFT(COALESCE(p_usage->>'endpoint', ''), 160),
        COALESCE(p_usage->>'project_id', ''),
        COALESCE(p_usage->>'api_key_id', ''),
        COALESCE(NULLIF(p_usage->>'unit', ''), 'requests'),
        COALESCE((p_usage->>'quantity')::numeric, 1),
        COALESCE(p_amount, 0),
        COALESCE(p_included, 0),
        1
    )
    ON CONFLICT (organization_id, day, meter, detail, endpoint, project_id, api_key_id) DO UPDATE
    SET quantity     = r.quantity + EXCLUDED.quantity,
        amount_usd   = r.amount_usd + EXCLUDED.amount_usd,
        included_usd = r.included_usd + EXCLUDED.included_usd,
        events       = r.events + 1,
        unit         = EXCLUDED.unit,
        updated_at   = now();
$$;

-- Usage that costs nothing: counted on the breakdown, no ledger row, no lock on the organization.
CREATE OR REPLACE FUNCTION public.record_free_usage(p_org_id uuid, p_usage jsonb)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
    SELECT public.add_usage_rollup(p_org_id, p_usage, 0, 0);
$$;

-- ── Charging ─────────────────────────────────────────────────────────────────

DROP FUNCTION IF EXISTS public.charge_organization_usage(uuid, numeric, text, text, jsonb, text);

CREATE OR REPLACE FUNCTION public.charge_organization_usage(
    p_org_id        uuid,
    p_amount        numeric,
    p_description   text,
    p_reference_id  text DEFAULT NULL,
    p_metadata      jsonb DEFAULT '{}'::jsonb,
    p_usage         jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    o            public.organizations%ROWTYPE;
    v_key        text;
    v_ends       timestamptz;
    v_used       numeric;
    v_spend      numeric;
    v_alerted    integer;
    v_before     numeric;
    v_after      numeric;
    v_included   numeric;
    v_rest       numeric;
    v_credits    numeric;
    v_over       numeric;
    v_billed     numeric := 0;
    v_shortfall  numeric := 0;
    v_unbilled   numeric;
    v_pct        numeric;
    v_alert      integer := NULL;
    v_usage      jsonb := COALESCE(p_usage, '{}'::jsonb);
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('success', true, 'charged', 0);
    END IF;

    -- Serialize charges per organization.
    SELECT * INTO o FROM public.organizations WHERE id = p_org_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Organization not found');
    END IF;

    -- Already charged for this request: charge nothing.
    IF p_reference_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.credit_transactions
        WHERE organization_id = p_org_id AND transaction_type = 'usage' AND reference_id = p_reference_id
    ) THEN
        RETURN jsonb_build_object('success', true, 'duplicate', true, 'new_balance', o.credits_balance);
    END IF;

    SELECT period_key, ends INTO v_key, v_ends FROM billing_period(o.billing_anchor_at, now());
    IF o.usage_period_key IS DISTINCT FROM v_key THEN
        v_used := 0; v_spend := 0; v_alerted := 0;
    ELSE
        v_used := COALESCE(o.included_usage_used_usd, 0);
        v_spend := COALESCE(o.usage_spend_usd, 0);
        v_alerted := COALESCE(o.spending_cap_alerted_pct, 0);
    END IF;

    -- Included usage, then credits, then the card (billing afterwards) or a negative balance.
    v_included := LEAST(p_amount, GREATEST(0, included_usage_allowance_usd(o.subscription_tier) - v_used));
    v_rest := p_amount - v_included;
    v_before := COALESCE(o.credits_balance, 0);
    v_credits := LEAST(v_rest, GREATEST(v_before, 0));
    v_over := v_rest - v_credits;
    IF o.postpaid_enabled THEN
        v_billed := v_over;
        v_after := v_before - v_credits;
    ELSE
        v_shortfall := v_over;
        v_after := v_before - v_rest;
    END IF;
    v_unbilled := COALESCE(o.unbilled_usage_usd, 0) + v_billed;

    -- What the organization pays beyond included usage this period.
    v_spend := v_spend + v_rest;
    IF o.spending_cap_usd IS NOT NULL AND o.spending_cap_usd > 0 THEN
        v_pct := v_spend / o.spending_cap_usd * 100;
        v_alert := CASE
            WHEN v_pct >= 100 AND v_alerted < 100 THEN 100
            WHEN v_pct >= 80 AND v_alerted < 80 THEN 80
            WHEN v_pct >= 50 AND v_alerted < 50 THEN 50
            ELSE NULL END;
    END IF;

    UPDATE public.organizations
    SET credits_balance = v_after,
        credits_updated_at = CASE WHEN v_after <> v_before THEN now() ELSE credits_updated_at END,
        usage_period_key = v_key,
        included_usage_used_usd = v_used + v_included,
        usage_spend_usd = v_spend,
        spending_cap_alerted_pct = GREATEST(v_alerted, COALESCE(v_alert, 0)),
        unbilled_usage_usd = v_unbilled
    WHERE id = p_org_id;

    INSERT INTO public.credit_transactions (
        organization_id, amount, transaction_type, description, reference_id,
        balance_before, balance_after, metadata, service, meter, included_usd, billed_usd
    ) VALUES (
        p_org_id, -p_amount, 'usage', p_description, p_reference_id,
        v_before, v_after,
        COALESCE(p_metadata, '{}'::jsonb)
            || CASE WHEN v_shortfall > 0 THEN jsonb_build_object('shortfall_usd', v_shortfall) ELSE '{}'::jsonb END
            || CASE WHEN p_usage IS NOT NULL THEN jsonb_build_object('usage', p_usage) ELSE '{}'::jsonb END,
        NULLIF(v_usage->>'category', ''), NULLIF(v_usage->>'meter', ''), v_included, v_billed
    );

    PERFORM public.add_usage_rollup(p_org_id, v_usage, p_amount, v_included);

    RETURN jsonb_build_object(
        'success', true,
        'new_balance', v_after,
        'included', v_included,
        'billed', v_billed,
        'shortfall', v_shortfall,
        'period', v_key,
        'period_ends', v_ends,
        'spend_usd', v_spend,
        'spending_cap_usd', o.spending_cap_usd,
        'cap_reached', o.spending_cap_usd IS NOT NULL AND o.spending_cap_usd > 0 AND v_spend >= o.spending_cap_usd,
        'alert_pct', v_alert,
        'unbilled_usd', v_unbilled,
        'credit_limit_usd', o.postpaid_credit_limit_usd,
        -- Bill early once unbilled usage reaches 80% of the credit limit (8700).
        'bill_due', o.postpaid_enabled AND v_unbilled >= 0.8 * COALESCE(o.postpaid_credit_limit_usd, 0)
    );
END;
$$;

-- ── Spending cap ─────────────────────────────────────────────────────────────

-- Set (or clear, with NULL) the cap. Alert levels re-arm against the new cap:
-- levels this period's spend has already passed stay sent, higher ones fire.
CREATE OR REPLACE FUNCTION public.set_spending_cap(p_org_id uuid, p_cap_usd numeric)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    o       public.organizations%ROWTYPE;
    v_key   text;
    v_ends  timestamptz;
    v_spend numeric;
    v_pct   numeric;
BEGIN
    IF p_cap_usd IS NOT NULL AND p_cap_usd <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Cap must be above zero');
    END IF;
    SELECT * INTO o FROM public.organizations WHERE id = p_org_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Organization not found');
    END IF;
    SELECT period_key, ends INTO v_key, v_ends FROM billing_period(o.billing_anchor_at, now());
    v_spend := CASE WHEN o.usage_period_key = v_key THEN COALESCE(o.usage_spend_usd, 0) ELSE 0 END;
    v_pct := CASE WHEN p_cap_usd IS NULL THEN 0 ELSE v_spend / p_cap_usd * 100 END;
    UPDATE public.organizations
    SET spending_cap_usd = p_cap_usd,
        usage_period_key = v_key,
        usage_spend_usd = v_spend,
        included_usage_used_usd = CASE WHEN o.usage_period_key = v_key THEN included_usage_used_usd ELSE 0 END,
        spending_cap_alerted_pct = CASE WHEN v_pct >= 100 THEN 100 WHEN v_pct >= 80 THEN 80 WHEN v_pct >= 50 THEN 50 ELSE 0 END
    WHERE id = p_org_id;
    RETURN jsonb_build_object(
        'success', true,
        'spending_cap_usd', p_cap_usd,
        'spend_usd', v_spend,
        'period', v_key,
        'period_ends', v_ends,
        'cap_reached', p_cap_usd IS NOT NULL AND v_spend >= p_cap_usd
    );
END;
$$;

-- ── Reading usage ────────────────────────────────────────────────────────────

-- The organization's current period: its bounds, and where it stands.
CREATE OR REPLACE FUNCTION public.usage_period_state(p_org_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    o      public.organizations%ROWTYPE;
    v_from timestamptz;
    v_to   timestamptz;
    v_key  text;
    v_cur  boolean;
BEGIN
    SELECT * INTO o FROM public.organizations WHERE id = p_org_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT starts, ends, period_key INTO v_from, v_to, v_key FROM billing_period(o.billing_anchor_at, now());
    v_cur := o.usage_period_key = v_key;
    RETURN jsonb_build_object(
        'period_key', v_key,
        'starts', v_from,
        'ends', v_to,
        'anchored', o.billing_anchor_at IS NOT NULL,
        'spend_usd', CASE WHEN v_cur THEN COALESCE(o.usage_spend_usd, 0) ELSE 0 END,
        'included_used_usd', CASE WHEN v_cur THEN COALESCE(o.included_usage_used_usd, 0) ELSE 0 END,
        'spending_cap_usd', o.spending_cap_usd,
        'postpaid_enabled', o.postpaid_enabled,
        'postpaid_paused', o.postpaid_paused_at IS NOT NULL,
        'unbilled_usd', COALESCE(o.unbilled_usage_usd, 0),
        'credit_limit_usd', o.postpaid_credit_limit_usd
    );
END;
$$;

-- Usage between two Lagos days (from inclusive, to exclusive), by meter and
-- source; with p_by_day, also by day (for the CSV).
CREATE OR REPLACE FUNCTION public.usage_period_summary(
    p_org_id uuid,
    p_from   date,
    p_to     date,
    p_by_day boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.amount_usd DESC), '[]'::jsonb)
    FROM (
        SELECT CASE WHEN p_by_day THEN day END AS day,
               meter, category, detail, endpoint, project_id, api_key_id,
               MAX(unit) AS unit,
               SUM(quantity) AS quantity,
               SUM(amount_usd) AS amount_usd,
               SUM(included_usd) AS included_usd,
               SUM(events) AS events
        FROM public.usage_rollups
        WHERE organization_id = p_org_id AND day >= p_from AND day < p_to
        GROUP BY 1, meter, category, detail, endpoint, project_id, api_key_id
    ) t;
$$;

-- ── Grants ───────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.billing_headroom(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_headroom(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.included_usage_remaining(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.included_usage_remaining(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.add_usage_rollup(uuid, jsonb, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_usage_rollup(uuid, jsonb, numeric, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.record_free_usage(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_free_usage(uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.charge_organization_usage(uuid, numeric, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.charge_organization_usage(uuid, numeric, text, text, jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.set_spending_cap(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_spending_cap(uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.usage_period_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usage_period_state(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.usage_period_summary(uuid, date, date, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usage_period_summary(uuid, date, date, boolean) TO service_role;
