-- What a long conversation said before the part that is sent with each message
-- (lib/tensor-chat-summary.ts): Tensor's one chat goes on for months, and what fell out of the
-- window is kept here as a running summary instead of being forgotten.
create table if not exists public.tensor_chat_summaries (
  chat_id uuid primary key references public.tensor_chats(id) on delete cascade,
  user_id uuid not null,
  content text not null,
  -- The last message the summary covers (its time): what came after is still in the window.
  through_at timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.tensor_chat_summaries enable row level security;
revoke all on table public.tensor_chat_summaries from anon, authenticated;
grant all on table public.tensor_chat_summaries to service_role;

comment on table public.tensor_chat_summaries is 'A running summary of what a conversation said before the part sent with each message.';

notify pgrst, 'reload schema';
