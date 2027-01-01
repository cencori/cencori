-- Muken's open-weight models with the refusals removed, at the prices its API reports
-- (GET https://api.muken.ai/v1/models, read 2027-01-01). Muken shows the Elastic ones, GLM 5.3 aside,
-- at half their list price with no end date: check these again if Muken changes them. Without an active
-- row the gateway answers 503 pricing_unavailable. Markup column is 0: the usage markup is applied in
-- code (lib/billing/usage-markup.ts). Safe to run again.
insert into public.model_pricing
    (provider, model_name, input_price_per_1k_tokens, output_price_per_1k_tokens, cached_input_price_per_1k_tokens,
     cencori_markup_percentage, is_active, pricing_source_url, pricing_reviewed_at, review_notes)
values
    ('muken', 'qwen4-35b-a3b-abliterated', 0.000040000, 0.000160000, 0.000010000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.04 in, $0.16 out, $0.01 cache read per 1M tokens.'),
    ('muken', 'deepseek-v4.1-flash-abliterated', 0.000100000, 0.000350000, 0.000020000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.1 in, $0.35 out, $0.02 cache read per 1M tokens.'),
    ('muken', 'deepseek-v4-flash-abliterated', 0.000100000, 0.000350000, 0.000020000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.1 in, $0.35 out, $0.02 cache read per 1M tokens.'),
    ('muken', 'glm-5.3-abliterated', 0.000700000, 0.002200000, 0.000130000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.7 in, $2.2 out, $0.13 cache read per 1M tokens.'),
    ('muken', 'glm-5.3-flash-abliterated', 0.000075000, 0.000250000, 0.000015000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.075 in, $0.25 out, $0.015 cache read per 1M tokens. Sale: list is $0.15 in, $0.5 out.'),
    ('muken', 'muse-glimmer-1.5-30b-abliterated', 0.000125000, 0.001000000, 0.000025000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.125 in, $1 out, $0.025 cache read per 1M tokens. Sale: list is $0.25 in, $2 out.'),
    ('muken', 'qwen3.8-27b-abliterated', 0.000125000, 0.001000000, 0.000025000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.125 in, $1 out, $0.025 cache read per 1M tokens. Sale: list is $0.25 in, $2 out.'),
    ('muken', 'qwen3.6-35b-a3b-abliterated', 0.000050000, 0.000450000, 0.000010000, 0, true, 'https://muken.ai/pricing', '2027-01-01T00:00:00Z', '$0.05 in, $0.45 out, $0.01 cache read per 1M tokens. Sale: list is $0.1 in, $0.9 out.')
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
