-- A bot's face from the avatar maker (tensorade.app, app/ui/avatar/spec.ts): skin, hair, facial
-- hair, glasses, earrings, headwear, top and background, each from a short list. Drawn by the page.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_bots add column if not exists avatar jsonb;
