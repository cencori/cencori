-- Price Ordina's Soltura 4 (added to the catalog 2026-12-19). Ordina gives
-- Cencori the model at no charge (confirmed by Ordina 2026-12-19), so the row
-- is $0 in and out and customers are not billed for it. A real $0 row, not the
-- retired free-models list: that list relabels the provider as Cencori, and
-- this model should keep Ordina's name. Usage is still logged per request.
-- Without an active row the gateway answers 503 pricing_unavailable.
-- Idempotent: updates the row if it exists, inserts it otherwise.

with updated as (
    update public.model_pricing set
        input_price_per_1k_tokens = 0,
        output_price_per_1k_tokens = 0,
        cached_input_price_per_1k_tokens = null,
        cencori_markup_percentage = 0,
        is_active = true,
        pricing_source_url = 'https://www.useordina.com/soltura',
        pricing_reviewed_at = '2026-12-19T00:00:00Z',
        pricing_expires_at = null,
        review_notes = 'Soltura 4, Ordina partner model, free to Cencori (Ordina, 2026-12-19). Text only, 200K context, 2K max output.',
        updated_at = now()
    where provider = 'ordina' and model_name = 'soltura-4'
    returning 1
)
insert into public.model_pricing (
    provider, model_name,
    input_price_per_1k_tokens, output_price_per_1k_tokens, cached_input_price_per_1k_tokens,
    cencori_markup_percentage, is_active,
    pricing_source_url, pricing_reviewed_at, pricing_expires_at,
    review_notes
)
select 'ordina', 'soltura-4',
    0, 0, null,
    0, true,
    'https://www.useordina.com/soltura', '2026-12-19T00:00:00Z', null,
    'Soltura 4, Ordina partner model, free to Cencori (Ordina, 2026-12-19). Text only, 200K context, 2K max output.'
where not exists (select 1 from updated)
  and not exists (select 1 from public.model_pricing where provider = 'ordina' and model_name = 'soltura-4');
