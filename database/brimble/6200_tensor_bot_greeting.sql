-- A bot's hello (lib/tensor-bots.ts): the first thing it says, written the moment it is made (or
-- Tensor gets its own computer) by a quick model call, not on its computer, so it shows at once.
-- The page shows it at the top of the bot's conversation; the bot is told it already said it.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_bots add column if not exists greeting text;
