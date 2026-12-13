-- This month's usage for the Billing page's running total: what each service
-- has cost so far and how much included usage paid. Months are Lagos months,
-- like included usage and the spending cap (8500_included_usage.sql). Reads
-- the usage ledger on idx_credit_transactions_org (organization_id, created_at).
-- Rows from before 8500 have no service column; they count as metadata.service
-- or 'other'. Server-only.

CREATE OR REPLACE FUNCTION public.usage_month_summary(p_org_id uuid, p_period text DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH bounds AS (
        SELECT COALESCE(p_period, public.included_usage_current_period()) AS period,
               (to_date(COALESCE(p_period, public.included_usage_current_period()), 'YYYY-MM')::timestamp
                   AT TIME ZONE 'Africa/Lagos') AS starts,
               -- Both ends in Lagos time: interval arithmetic on a timestamptz uses the
               -- session's zone, which can cross a daylight-saving change.
               ((to_date(COALESCE(p_period, public.included_usage_current_period()), 'YYYY-MM') + interval '1 month')::timestamp
                   AT TIME ZONE 'Africa/Lagos') AS ends
    ),
    rows AS (
        SELECT COALESCE(ct.service, ct.metadata->>'service', 'other') AS service,
               SUM(-ct.amount)                     AS amount_usd,
               SUM(COALESCE(ct.included_usd, 0))   AS included_usd,
               COUNT(*)                            AS charges
        FROM public.credit_transactions ct, bounds b
        WHERE ct.organization_id = p_org_id
          AND ct.transaction_type = 'usage'
          AND ct.created_at >= b.starts
          AND ct.created_at <  b.ends
        GROUP BY 1
    )
    SELECT jsonb_build_object(
        'period', (SELECT period FROM bounds),
        'services', COALESCE(
            (SELECT jsonb_agg(jsonb_build_object(
                        'service', service,
                        'amount_usd', amount_usd,
                        'included_usd', included_usd,
                        'charges', charges)
                    ORDER BY amount_usd DESC)
             FROM rows),
            '[]'::jsonb)
    );
$$;

REVOKE ALL ON FUNCTION public.usage_month_summary(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usage_month_summary(uuid, text) TO service_role;
