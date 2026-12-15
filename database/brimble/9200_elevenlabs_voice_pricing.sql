-- ElevenLabs voice for Tensor (2026-12-15): Scribe transcribes the mic, Flash v2.5 reads replies
-- aloud. Without an active row the gateway answers 503 pricing_unavailable for the model.
--
-- Rates from ElevenLabs' API pricing page (elevenlabs.io/pricing/api, read 2026-12-15), the same
-- on every plan:
--   Scribe v3 / Scribe v2 (batch)   $0.20 per hour of audio = $0.003333 per minute
--   Flash / Turbo text to speech    $0.04 per 1K characters (the old row said $0.11)
-- Markup column is 0: the usage markup is applied in code (lib/billing/usage-markup.ts).
-- Idempotent: updates a row that exists, inserts it otherwise.

with v (model_name, per_1k_chars, per_minute, notes) as (values
    ('scribe_v3',         null::numeric, 0.003333::numeric, 'Scribe v3 batch: $0.20/hour, billed per second.'),
    ('scribe_v2',         null::numeric, 0.003333::numeric, 'Scribe v2 batch: $0.20/hour, billed per second.'),
    ('eleven_flash_v2_5', 0.040000::numeric, null::numeric, 'Flash v2.5: $0.04 per 1K characters (Flash / Turbo row).'),
    ('eleven_turbo_v2_5', 0.040000::numeric, null::numeric, 'Turbo v2.5: $0.04 per 1K characters (Flash / Turbo row).')
),
updated as (
    update public.model_pricing mp set
        price_per_1k_chars = v.per_1k_chars,
        price_per_minute = v.per_minute,
        cencori_markup_percentage = 0,
        is_active = true,
        pricing_source_url = 'https://elevenlabs.io/pricing/api',
        pricing_reviewed_at = '2026-12-15T00:00:00Z',
        review_notes = v.notes,
        updated_at = now()
    from v
    where mp.provider = 'elevenlabs' and mp.model_name = v.model_name
    returning mp.model_name
)
insert into public.model_pricing (
    provider, model_name,
    input_price_per_1k_tokens, output_price_per_1k_tokens,
    cencori_markup_percentage, is_active,
    price_per_1k_chars, price_per_minute,
    pricing_source_url, pricing_reviewed_at, review_notes
)
select 'elevenlabs', v.model_name,
    0, 0,
    0, true,
    v.per_1k_chars, v.per_minute,
    'https://elevenlabs.io/pricing/api', '2026-12-15T00:00:00Z', v.notes
from v
where v.model_name not in (select model_name from updated)
  and not exists (select 1 from public.model_pricing p where p.provider = 'elevenlabs' and p.model_name = v.model_name);
