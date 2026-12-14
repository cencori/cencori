-- Spreadsheets a bot makes for its person (lib/tensor-sheets.ts): a budget, an invoice, a stock
-- list. Kept here as documents are (7300_tensor_documents.sql), so one opens at once from its card
-- in the conversation, the person can edit it in the panel, and it downloads as Excel or CSV.
--
-- sheets is a list of { name, rows }, each row a list of cells as typed: a number, words, or a
-- formula starting with = (lib/tensor-sheet-calc.ts works them out).
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create table if not exists public.tensor_sheets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  -- The bot that made it, and the conversation it was made in (kept if either goes).
  bot_id uuid references public.tensor_bots(id) on delete set null,
  chat_id uuid references public.tensor_chats(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  sheets jsonb not null default '[]'::jsonb check (jsonb_typeof(sheets) = 'array' and octet_length(sheets::text) <= 4000000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists tensor_sheets_user_idx
  on public.tensor_sheets (user_id, updated_at desc)
  where archived_at is null;

create index if not exists tensor_sheets_chat_idx
  on public.tensor_sheets (chat_id, updated_at desc)
  where archived_at is null;

alter table public.tensor_sheets enable row level security;
revoke all on table public.tensor_sheets from anon, authenticated;
grant all on table public.tensor_sheets to service_role;

comment on table public.tensor_sheets is 'Spreadsheets a bot makes for its person: cells as typed (formulas too), opened from a card, edited in the panel, downloaded as Excel or CSV.';
