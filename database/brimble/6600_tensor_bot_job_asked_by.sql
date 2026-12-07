-- Bots handing work to each other (lib/tensor-bot-jobs.ts, ask_bot). A job one bot asks another
-- for runs on the asked bot's computer and is reported in the asked bot's conversation, as any
-- job is; these say who asked, so the asking bot can tell its owner what came of it in its own
-- conversation too.
--
--   asked_by_bot_id   the bot that asked; null is the owner's own request.
--   asked_in_chat_id  that bot's conversation, where it relays the answer.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Only adds columns; the
-- build that is live while it runs does not read them.

alter table public.tensor_bot_jobs
  add column if not exists asked_by_bot_id uuid references public.tensor_bots(id) on delete set null,
  add column if not exists asked_in_chat_id uuid references public.tensor_chats(id) on delete set null;

comment on column public.tensor_bot_jobs.asked_by_bot_id is 'The bot that asked for this job; null is the owner.';
comment on column public.tensor_bot_jobs.asked_in_chat_id is 'The asking bot''s conversation, where it relays the answer.';
