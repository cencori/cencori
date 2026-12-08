-- Groups of bots (lib/tensor-bot-groups.ts): a conversation of the person's with several of their
-- bots at once, each answering as itself (its own tools and computer) when what is said is for it.
-- The conversation is a plain chat (tensor_chats); a bot's message in it says which bot it was.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create table if not exists public.tensor_bot_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text not null check (char_length(name) between 1 and 60),
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create index if not exists tensor_bot_groups_user_idx
  on public.tensor_bot_groups (user_id, updated_at desc)
  where archived_at is null;

create table if not exists public.tensor_bot_group_members (
  group_id uuid not null references public.tensor_bot_groups(id) on delete cascade,
  bot_id uuid not null references public.tensor_bots(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (group_id, bot_id)
);

create index if not exists tensor_bot_group_members_bot_idx on public.tensor_bot_group_members (bot_id);

-- Which bot said a message, in a group; null in a conversation with one bot (it is that bot's).
alter table public.tensor_chat_messages add column if not exists bot_id uuid;

alter table public.tensor_bot_groups enable row level security;
alter table public.tensor_bot_group_members enable row level security;
revoke all on table public.tensor_bot_groups from anon, authenticated;
revoke all on table public.tensor_bot_group_members from anon, authenticated;
grant all on table public.tensor_bot_groups to service_role;
grant all on table public.tensor_bot_group_members to service_role;

comment on table public.tensor_bot_groups is 'A conversation of the person''s with several of their bots at once.';
comment on column public.tensor_chat_messages.bot_id is 'In a group of bots, which bot said this message.';
