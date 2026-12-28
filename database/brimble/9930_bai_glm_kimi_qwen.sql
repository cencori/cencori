-- GLM, Kimi and Qwen models served through B.AI, at its standard reference prices
-- (docs.b.ai/llmservice/pricing-and-usage, read 2026-12-28; its limited-time discounts are not
-- modelled). Without an active row the gateway answers 503 pricing_unavailable. Markup column is 0:
-- the usage markup is applied in code (lib/billing/usage-markup.ts). Safe to run again.
insert into public.model_pricing
    (provider, model_name, input_price_per_1k_tokens, output_price_per_1k_tokens, cached_input_price_per_1k_tokens,
     cencori_markup_percentage, is_active, pricing_source_url, pricing_reviewed_at, review_notes)
values
    ('bai', 'glm-5.4', 0.00140000, 0.00440000, 0.00026000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $1.40 in, $4.40 out, $0.26 cache read per 1M tokens.'),
    ('bai', 'glm-5.3', 0.00140000, 0.00440000, 0.00028000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $1.40 in, $4.40 out, $0.28 cache read per 1M tokens.'),
    ('bai', 'glm-5.3-flashx', 0.00037000, 0.00125000, 0.00007500, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $0.37 in, $1.25 out, $0.075 cache read per 1M tokens.'),
    ('bai', 'kimi-k3.1-pro', 0.00200000, 0.01000000, 0.00020000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $2.00 in, $10.00 out, $0.2 cache read per 1M tokens.'),
    ('bai', 'kimi-k3.1-pro-highspeed', 0.00400000, 0.02000000, 0.00020000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $4.00 in, $20.00 out, $0.2 cache read per 1M tokens.'),
    ('bai', 'kimi-k3', 0.00300000, 0.01500000, 0.00030000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $3.00 in, $15.00 out, $0.3 cache read per 1M tokens.'),
    ('bai', 'kimi-k2.8-preview', 0.00100000, 0.00400000, 0.00025000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $1.00 in, $4.00 out, $0.25 cache read per 1M tokens.'),
    ('bai', 'qwen4-max', 0.00150000, 0.00450000, 0.00007500, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $1.50 in, $4.50 out, $0.075 cache read per 1M tokens.'),
    ('bai', 'qwen3.8-max', 0.00200000, 0.00600000, 0.00025000, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $2.00 in, $6.00 out, $0.25 cache read per 1M tokens.'),
    ('bai', 'qwen3.8-27b', 0.00022000, 0.00160000, 0.00002200, 0, true, 'https://docs.b.ai/llmservice/pricing-and-usage/', '2026-12-28T00:00:00Z', 'Via B.AI: $0.22 in, $1.60 out, $0.022 cache read per 1M tokens.')
on conflict (provider, model_name) do update set
    input_price_per_1k_tokens = excluded.input_price_per_1k_tokens,
    output_price_per_1k_tokens = excluded.output_price_per_1k_tokens,
    cached_input_price_per_1k_tokens = excluded.cached_input_price_per_1k_tokens,
    cencori_markup_percentage = excluded.cencori_markup_percentage,
    is_active = excluded.is_active,
    pricing_source_url = excluded.pricing_source_url,
    pricing_reviewed_at = excluded.pricing_reviewed_at,
    review_notes = excluded.review_notes,
    updated_at = now();
