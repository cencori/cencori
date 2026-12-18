-- Home "Prompt caching" card: how much of an organization's prompts were
-- read from the provider's cache, and what Cencori's own response cache saved,
-- day by day (Africa/Lagos days).
--
-- One row per day, model and provider: cache reads, cache writes and uncached
-- prompt tokens from ai_requests (the token buckets the gateway logs on every
-- request), plus the response cache's recorded savings from
-- prompt_cache_events. The app prices the cache reads per model, so the
-- estimate follows model_pricing as it changes.
--
-- plpgsql, so the body is checked when it runs rather than when it is
-- created: a database missing one of the columns makes the card show nothing
-- instead of failing the deploy. Idempotent; no table changes.

CREATE OR REPLACE FUNCTION public.org_prompt_cache_stats(p_project_ids uuid[], p_start timestamptz)
RETURNS TABLE (
    day date,
    model text,
    provider text,
    cache_read_tokens bigint,
    cache_write_tokens bigint,
    uncached_prompt_tokens bigint,
    response_cache_saved_usd numeric
)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    WITH requests AS (
        SELECT
            (r.created_at AT TIME ZONE 'Africa/Lagos')::date AS day,
            COALESCE(r.model, 'unknown') AS model,
            COALESCE(r.provider, 'unknown') AS provider,
            SUM(COALESCE(r.cache_read_tokens, 0))::bigint AS cache_read_tokens,
            SUM(COALESCE(r.cache_write_tokens, 0))::bigint AS cache_write_tokens,
            -- Unsplit rows (cache activity without an uncached count) fall back
            -- to the whole prompt: the hit rate comes out low, never high.
            SUM(COALESCE(r.uncached_prompt_tokens, r.prompt_tokens, 0))::bigint AS uncached_prompt_tokens
        FROM public.ai_requests r
        WHERE r.project_id = ANY (p_project_ids)
          AND r.created_at >= p_start
        GROUP BY 1, 2, 3
    ),
    responses AS (
        SELECT
            (e.created_at AT TIME ZONE 'Africa/Lagos')::date AS day,
            SUM(COALESCE(e.cost_saved_usd, 0))::numeric AS saved
        FROM public.prompt_cache_events e
        WHERE e.project_id = ANY (p_project_ids)
          AND e.created_at >= p_start
          AND e.event_type IN ('hit_exact', 'hit_semantic')
        GROUP BY 1
    )
    SELECT q.day, q.model, q.provider, q.cache_read_tokens, q.cache_write_tokens, q.uncached_prompt_tokens, 0::numeric
    FROM requests q
    UNION ALL
    SELECT s.day, NULL::text, NULL::text, 0::bigint, 0::bigint, 0::bigint, s.saved
    FROM responses s;
END;
$$;

REVOKE ALL ON FUNCTION public.org_prompt_cache_stats(uuid[], timestamptz) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION public.org_prompt_cache_stats(uuid[], timestamptz) FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON FUNCTION public.org_prompt_cache_stats(uuid[], timestamptz) FROM authenticated';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION public.org_prompt_cache_stats(uuid[], timestamptz) TO service_role';
    END IF;
END $$;
