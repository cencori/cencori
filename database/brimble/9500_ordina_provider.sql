-- Ordina (Soltura conversation model) joins the catalog as provider `ordina`;
-- let provider_keys accept it for BYOK. Guarded: keeps whatever vendors the
-- live constraint already allows (and any already stored) and only adds
-- 'ordina', so it can never fail on rows the hand-written list forgot.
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

    IF def IS NOT NULL AND def LIKE '%''ordina''%' THEN
        RETURN;
    END IF;

    SELECT array_agg(DISTINCT v ORDER BY v) INTO allowed FROM (
        SELECT (regexp_matches(coalesce(def, ''), '''([^'']+)''', 'g'))[1] AS v
        UNION SELECT provider FROM public.provider_keys
        UNION SELECT 'ordina'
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
