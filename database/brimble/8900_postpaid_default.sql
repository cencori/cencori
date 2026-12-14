-- Billing afterwards is on by default (decided 2026-12-13).
--
-- From the platform price start (January 1, 2027), every Pro or Team
-- organization with a saved card has billing afterwards turned on, unless
-- someone in it turned it off. After that, saving a card turns it on. Turning
-- it off is remembered, so it is never turned back on for them.
--
-- The choice lives in its own table, not a column on organizations: adding a
-- column needs a lock the nightly backup's pg_dump holds for its whole run,
-- which failed two deploys on 2026-12-14.

CREATE TABLE IF NOT EXISTS public.postpaid_opt_outs (
    organization_id uuid PRIMARY KEY,
    opted_out_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.postpaid_opt_outs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.postpaid_opt_outs FROM anon, authenticated;
GRANT ALL ON TABLE public.postpaid_opt_outs TO service_role;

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
        DELETE FROM public.postpaid_opt_outs WHERE organization_id = p_org_id;
    ELSE
        -- Off by choice: the default never turns it back on.
        UPDATE public.organizations SET postpaid_enabled = false WHERE id = p_org_id;
        INSERT INTO public.postpaid_opt_outs (organization_id) VALUES (p_org_id) ON CONFLICT DO NOTHING;
    END IF;
    RETURN jsonb_build_object('success', true, 'postpaid_enabled', p_enabled);
END;
$$;

-- Turn billing afterwards on for eligible organizations that haven't turned it
-- off: one organization, or (NULL) all of them. Returns the ids turned on.
CREATE OR REPLACE FUNCTION public.enable_default_postpaid(p_org_id uuid DEFAULT NULL)
RETURNS uuid[]
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_ids uuid[];
BEGIN
    WITH eligible AS (
        SELECT o.id, (SELECT period_key FROM billing_period(o.billing_anchor_at, now())) AS key
        FROM public.organizations o
        WHERE (p_org_id IS NULL OR o.id = p_org_id)
          AND o.subscription_tier IN ('pro', 'team')
          AND NOT COALESCE(o.postpaid_enabled, false)
          AND NOT EXISTS (SELECT 1 FROM public.postpaid_opt_outs x WHERE x.organization_id = o.id)
          AND EXISTS (
              SELECT 1 FROM public.billing_accounts b
              WHERE b.organization_id = o.id AND b.default_payment_method_id IS NOT NULL
          )
        FOR UPDATE OF o SKIP LOCKED
    ), turned_on AS (
        UPDATE public.organizations o
        SET postpaid_enabled = true,
            postpaid_enabled_at = COALESCE(o.postpaid_enabled_at, now()),
            last_billed_period_key = COALESCE(o.last_billed_period_key, e.key)
        FROM eligible e
        WHERE o.id = e.id
        RETURNING o.id
    )
    SELECT COALESCE(array_agg(id), '{}') INTO v_ids FROM turned_on;
    RETURN v_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.set_postpaid(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_postpaid(uuid, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.enable_default_postpaid(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enable_default_postpaid(uuid) TO service_role;
