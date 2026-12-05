-- The credit meter (lib/tensor-billing.ts usageMeters): each top-up starts it again at 0, against
-- what there was to spend right after it landed (what was left, and what it bought). Recorded by
-- lib/tensor-refills.ts once the payment is applied; null for top-ups from before, which the meter
-- reads as what they bought.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_refills add column if not exists pool_microusd bigint;
