-- Muken (Grayson decision model) joins the catalog as provider `muken`;
-- let provider_keys accept it for BYOK. Guarded: keeps whatever vendors the
-- live constraint already allows (and any already stored) and only adds
-- 'muken', so it can never fail on rows the hand-written list forgot.
DO $$
DECLARE
    def text;
    allowed text[];
BEGIN
    IF to_regclass('public.provider_keys') IS NULL THEN
        RETURN;
    END IF;

    SELECT pg_get_constraintdef(oid) INTO def
    FROM pg_constraint
    WHERE conrelid = 'public.provider_keys'::regclass
      AND conname = 'provider_keys_provider_check';

    IF def IS NOT NULL AND def LIKE '%''muken''%' THEN
        RETURN;
    END IF;

    SELECT array_agg(DISTINCT v ORDER BY v) INTO allowed FROM (
        SELECT (regexp_matches(coalesce(def, ''), '''([^'']+)''', 'g'))[1] AS v
        UNION SELECT provider FROM public.provider_keys
        UNION SELECT 'muken'
    ) s WHERE v IS NOT NULL;

    IF def IS NULL THEN
        -- No constraint today: don't introduce one here.
        RETURN;
    END IF;

    ALTER TABLE public.provider_keys DROP CONSTRAINT provider_keys_provider_check;
    EXECUTE format(
        'ALTER TABLE public.provider_keys ADD CONSTRAINT provider_keys_provider_check CHECK (provider IN (%s))',
        (SELECT string_agg(quote_literal(a), ', ') FROM unnest(allowed) a)
    );
END $$;

-- Price Grayson: $0.0175 per 1M input tokens at launch, switching by itself to
-- the $0.035 list rate after January 31, 2027. Output tokens are free.
-- Source: https://muken.ai/pricing (read 2026-12-23). Markup column is 0: the
-- usage markup is applied in code (lib/billing/usage-markup.ts).
-- Without an active row the gateway answers 503 pricing_unavailable.
-- Idempotent: updates the row if it exists, inserts it otherwise.

with updated as (
    update public.model_pricing set
        input_price_per_1k_tokens = 0.0000175,
        output_price_per_1k_tokens = 0,
        cached_input_price_per_1k_tokens = null,
        pricing_expires_at = '2027-02-01T00:00:00Z',
        next_input_price_per_1k_tokens = 0.000035,
        next_output_price_per_1k_tokens = 0,
        cencori_markup_percentage = 0,
        is_active = true,
        pricing_source_url = 'https://muken.ai/pricing',
        pricing_reviewed_at = '2026-12-23T00:00:00Z',
        review_notes = 'Grayson decision model via the Judgment API. Input-only billing, launch rate through 2027-01-31, then list rate. 32K context.',
        updated_at = now()
    where provider = 'muken' and model_name = 'grayson-1'
    returning 1
)
insert into public.model_pricing (
    provider, model_name,
    input_price_per_1k_tokens, output_price_per_1k_tokens,
    pricing_expires_at, next_input_price_per_1k_tokens, next_output_price_per_1k_tokens,
    cencori_markup_percentage, is_active,
    pricing_source_url, pricing_reviewed_at, review_notes
)
select 'muken', 'grayson-1',
    0.0000175, 0,
    '2027-02-01T00:00:00Z'::timestamptz, 0.000035, 0,
    0, true,
    'https://muken.ai/pricing', '2026-12-23T00:00:00Z'::timestamptz,
    'Grayson decision model via the Judgment API. Input-only billing, launch rate through 2027-01-31, then list rate. 32K context.'
where not exists (select 1 from updated)
  and not exists (select 1 from public.model_pricing where provider = 'muken' and model_name = 'grayson-1');
