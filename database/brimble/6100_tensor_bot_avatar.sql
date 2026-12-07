-- A bot's face from the avatar maker (tensorade.app, app/ui/avatar/spec.ts): one of Microsoft's
-- Fluent Emoji 3D people, a skin tone and a background colour. Drawn by the page.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_bots add column if not exists avatar jsonb;
