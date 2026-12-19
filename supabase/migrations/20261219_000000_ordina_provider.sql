-- Ordina (Soltura conversation model) joins the catalog as provider `ordina`,
-- so BYOK must accept it. Production applies the guarded equivalent in
-- database/brimble/9500_ordina_provider.sql.

ALTER TABLE public.provider_keys
    DROP CONSTRAINT IF EXISTS provider_keys_provider_check;

ALTER TABLE public.provider_keys
    ADD CONSTRAINT provider_keys_provider_check CHECK (provider IN (
        'openai', 'anthropic', 'google', 'mistral', 'groq',
        'cohere', 'together', 'perplexity', 'openrouter', 'xai',
        'meta', 'huggingface', 'qwen', 'deepseek',
        'zai', 'cerebras', 'maximo', 'helix', 'bai', 'centaur',
        'typesafe', 'cloudflare', 'ordina',
        'deepgram', 'cartesia', 'spitch', 'assemblyai', 'elevenlabs'
    ));
