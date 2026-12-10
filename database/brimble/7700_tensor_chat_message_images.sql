-- Pictures they sent with a message to a bot (lib/tensor-chat-images.ts): kept in storage, their
-- addresses here, so the bot can hand one to its computer for a project (a site's hero image),
-- in that message or a later one. Null for a message without pictures.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_chat_messages add column if not exists images jsonb;
