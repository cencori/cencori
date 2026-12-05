-- Scheduled tasks in Tensor's chats (lib/tensor-schedules.ts). Someone asks Tensor to do something
-- on a schedule ("every morning at 8, tell me what happened in my business"); Tensor keeps it here.
-- When it is due, Cencori's once-a-minute sweep runs it as a turn in the chat it was set up in, with
-- nobody there: Tensor's answer is posted in that chat and emailed to them. The chat is a plain
-- chat (chat_id) or one of a project's chats (task_id and cloud_chat_id), where the turn runs on the
-- project's own computer, in that chat's conversation.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.tensor_chat_schedules (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid references public.tensor_chats(id) on delete cascade,
  task_id uuid references public.tensor_cloud_tasks(id) on delete cascade,
  cloud_chat_id uuid references public.tensor_cloud_chats(id) on delete cascade,
  user_id uuid not null,
  -- A short name ("Morning report") and what to do each time, written to be read with nobody there.
  title text not null,
  task text not null,
  -- When: once, daily, on weekdays, on some days of the week (0 Sunday to 6 Saturday), or on a day
  -- of the month (the month's last day when it has fewer), at a time on the person's own clock.
  repeat text not null check (repeat in ('once', 'daily', 'weekdays', 'weekly', 'monthly')),
  at_time text not null check (at_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days smallint[],
  day_of_month smallint check (day_of_month between 1 and 31),
  on_date date,
  time_zone text not null,
  -- Whether each answer is also emailed to them.
  email boolean not null default true,
  -- active: runs when due; paused: kept, not run; done: a one-off that has run.
  status text not null default 'active' check (status in ('active', 'paused', 'done')),
  next_run_at timestamptz,
  -- Set while a server runs it, so no other takes it; an old one is a run a server dropped.
  running_since timestamptz,
  last_run_at timestamptz,
  last_message_id uuid references public.tensor_chat_messages(id) on delete set null,
  last_error text,
  runs integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tensor_chat_schedules_place_check check (
    (chat_id is not null and task_id is null and cloud_chat_id is null)
    or (chat_id is null and task_id is not null and cloud_chat_id is not null)
  )
);

create index if not exists tensor_chat_schedules_due_idx
  on public.tensor_chat_schedules (next_run_at)
  where status = 'active';
create index if not exists tensor_chat_schedules_user_idx
  on public.tensor_chat_schedules (user_id, created_at);

-- Reached only by the server, with the service role. A browser never reads this table.
alter table public.tensor_chat_schedules enable row level security;
revoke all on table public.tensor_chat_schedules from anon, authenticated;
grant all on table public.tensor_chat_schedules to service_role;

comment on table public.tensor_chat_schedules is
  'Tasks Tensor runs on a schedule in a chat, posting each answer there and emailing it.';

-- Each person's clock, as their browser last said it, for times set where no browser says it (a
-- project's chat, whose turns run on the project's computer).
create table if not exists public.tensor_user_time_zones (
  user_id uuid primary key,
  time_zone text not null,
  updated_at timestamptz not null default now()
);

alter table public.tensor_user_time_zones enable row level security;
revoke all on table public.tensor_user_time_zones from anon, authenticated;
grant all on table public.tensor_user_time_zones to service_role;
