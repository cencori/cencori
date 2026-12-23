-- Muken (Grayson decision model) joins the catalog as provider `muken`, so
-- BYOK must accept it. Production applies the guarded equivalent, plus the
-- Grayson pricing row, in database/brimble/9740_muken_grayson.sql.

ALTER TABLE public.provider_keys
    DROP CONSTRAINT IF EXISTS provider_keys_provider_check;

ALTER TABLE public.provider_keys
    ADD CONSTRAINT provider_keys_provider_check CHECK (provider IN (
        'openai', 'anthropic', 'google', 'mistral', 'groq',
        'cohere', 'together', 'perplexity', 'openrouter', 'xai',
        'meta', 'huggingface', 'qwen', 'deepseek',
        'zai', 'cerebras', 'maximo', 'helix', 'bai', 'centaur',
        'typesafe', 'cloudflare', 'ordina', 'muken',
        'deepgram', 'cartesia', 'spitch', 'assemblyai', 'elevenlabs'
    ));
