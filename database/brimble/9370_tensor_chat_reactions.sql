-- Emoji reactions on messages in a plain chat (lib/tensor-chats.ts): Tensor reacting to theirs, the
-- way a person does in a chat, and later theirs on Tensor's. One per message from each side.
create table if not exists public.tensor_chat_reactions (
  message_id uuid not null references public.tensor_chat_messages(id) on delete cascade,
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  -- tensor, or user.
  by text not null,
  emoji text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, by)
);
create index if not exists tensor_chat_reactions_chat_idx on public.tensor_chat_reactions (chat_id);

alter table public.tensor_chat_reactions enable row level security;
revoke all on table public.tensor_chat_reactions from anon, authenticated;
grant all on table public.tensor_chat_reactions to service_role;

notify pgrst, 'reload schema';
