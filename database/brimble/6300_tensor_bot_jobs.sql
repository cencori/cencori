-- Work a bot does on its computer (lib/tensor-bot-jobs.ts). A bot's conversation is a plain chat,
-- fast; when a message needs real work (code, files, building, publishing) the bot hands it to its
-- computer as a job: run there in the background, followed by a card in the conversation, its
-- result posted back into the conversation when it is done.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.tensor_bot_jobs (
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null references public.tensor_bots(id) on delete cascade,
  user_id uuid not null,
  -- The conversation it came from, where its result is posted.
  plain_chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  job text not null,
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  result text,
  error text,
  result_message_id uuid references public.tensor_chat_messages(id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists tensor_bot_jobs_bot_idx on public.tensor_bot_jobs (bot_id, started_at desc);

alter table public.tensor_bot_jobs enable row level security;
revoke all on table public.tensor_bot_jobs from anon, authenticated;
grant all on table public.tensor_bot_jobs to service_role;

comment on table public.tensor_bot_jobs is 'Work a bot hands from its conversation to its computer, and what came of it.';
