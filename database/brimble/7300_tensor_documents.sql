-- Documents a bot writes for its person (lib/tensor-documents.ts): a letter, a proposal, a plan,
-- notes. Markdown, kept here rather than on the bot's computer, so one opens at once from its card
-- in the conversation, the person can edit it in the panel, and it downloads as Word, PDF or
-- Markdown (lib/tensor-research-export.ts, as research reports do).
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create table if not exists public.tensor_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  -- The bot that wrote it, and the conversation it was written in (kept if either goes).
  bot_id uuid references public.tensor_bots(id) on delete set null,
  chat_id uuid references public.tensor_chats(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  body text not null default '' check (char_length(body) <= 400000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists tensor_documents_user_idx
  on public.tensor_documents (user_id, updated_at desc)
  where archived_at is null;

create index if not exists tensor_documents_chat_idx
  on public.tensor_documents (chat_id, updated_at desc)
  where archived_at is null;

alter table public.tensor_documents enable row level security;
revoke all on table public.tensor_documents from anon, authenticated;
grant all on table public.tensor_documents to service_role;

comment on table public.tensor_documents is 'Documents a bot writes for its person, in Markdown: opened from a card, edited in the panel, downloaded as Word, PDF or Markdown.';
