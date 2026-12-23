-- Tensor texts first every day (lib/tensor-check-ins.ts), shows them one thing it can do a day
-- (tensor_lessons), and tells them of important email as it comes (lib/tensor-mail-alerts.ts).
-- New tables rather than new columns: altering a busy table waits behind the database's backups.

-- When someone last wrote to Tensor, in any of their chats.
create index if not exists tensor_chat_messages_theirs_idx
  on public.tensor_chat_messages (user_id, created_at desc) where role = 'user';

-- What Tensor has shown each person it can do, so each is shown once in a long while.
create table if not exists public.tensor_lessons (
  user_id uuid not null,
  topic text not null,
  taught_at timestamptz not null default now(),
  primary key (user_id, topic)
);
alter table public.tensor_lessons enable row level security;
revoke all on table public.tensor_lessons from anon, authenticated;
grant all on table public.tensor_lessons to service_role;

-- The Gmail connections being watched for new mail: one trigger at the provider for each.
create table if not exists public.tensor_mail_watches (
  connection_id uuid primary key,
  user_id uuid not null,
  account_id text not null unique,
  -- Null until it is set up; `error` says why it could not be, `checked_at` when it was last tried.
  trigger_id text,
  error text,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists tensor_mail_watches_user_idx on public.tensor_mail_watches (user_id);
alter table public.tensor_mail_watches enable row level security;
revoke all on table public.tensor_mail_watches from anon, authenticated;
grant all on table public.tensor_mail_watches to service_role;

-- People who asked not to be told about their mail.
create table if not exists public.tensor_mail_off (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);
alter table public.tensor_mail_off enable row level security;
revoke all on table public.tensor_mail_off from anon, authenticated;
grant all on table public.tensor_mail_off to service_role;

-- Emails already looked at (the provider may send one twice). Nothing of the email itself is kept.
create table if not exists public.tensor_mail_seen (
  user_id uuid not null,
  message_id text not null,
  told boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (user_id, message_id)
);
create index if not exists tensor_mail_seen_created_idx on public.tensor_mail_seen (created_at);
alter table public.tensor_mail_seen enable row level security;
revoke all on table public.tensor_mail_seen from anon, authenticated;
grant all on table public.tensor_mail_seen to service_role;

-- People who wrote lately but only in ordinary chats were never looked in on: start them, spread out.
update public.user_profiles p
set next_check_in_at = now() + random() * interval '6 hours'
where p.next_check_in_at is null
  and exists (
    select 1 from public.tensor_chat_messages m
    where m.user_id = p.id and m.role = 'user' and m.created_at > now() - interval '7 days'
  );

notify pgrst, 'reload schema';
