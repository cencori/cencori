-- Tensor texts first (lib/tensor-check-ins.ts): when to look in on someone next, whether they
-- turned it off, and each time Tensor spoke first (so the next one says something new and knows
-- whether the last was answered).
alter table public.user_profiles add column if not exists next_check_in_at timestamptz;
alter table public.user_profiles add column if not exists check_ins_off boolean not null default false;
-- One check-in at a time (whichever comes second stands down), and what Tensor was about to say
-- when they wrote first.
alter table public.user_profiles add column if not exists check_in_started_at timestamptz;
alter table public.user_profiles add column if not exists check_in_interrupted_at timestamptz;
alter table public.user_profiles add column if not exists check_in_draft text;
create index if not exists user_profiles_next_check_in_idx on public.user_profiles (next_check_in_at) where next_check_in_at is not null;

create table if not exists public.tensor_check_ins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  message_id uuid not null references public.tensor_chat_messages(id) on delete cascade,
  -- morning, later (after a quiet while), follow_up (a moment it set, or an event), or opened (they
  -- opened the chat on a new day).
  kind text not null,
  created_at timestamptz not null default now()
);
create index if not exists tensor_check_ins_user_idx on public.tensor_check_ins (user_id, created_at desc);

alter table public.tensor_check_ins enable row level security;
revoke all on table public.tensor_check_ins from anon, authenticated;
grant all on table public.tensor_check_ins to service_role;

-- What Tensor will come back to them about, and when (its open loops: follow_up_later), and things
-- that happened they would want to hear about (events, told together while waiting: key).
create table if not exists public.tensor_follow_ups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  due_at timestamptz not null,
  about text not null,
  kind text not null default 'follow_up',
  key text,
  -- pending, done, cancelled, or skipped (it could not be told).
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create index if not exists tensor_follow_ups_due_idx on public.tensor_follow_ups (due_at) where status = 'pending';
create index if not exists tensor_follow_ups_user_idx on public.tensor_follow_ups (user_id, status);
create unique index if not exists tensor_follow_ups_key_idx on public.tensor_follow_ups (user_id, key) where status = 'pending' and key is not null;

alter table public.tensor_follow_ups enable row level security;
revoke all on table public.tensor_follow_ups from anon, authenticated;
grant all on table public.tensor_follow_ups to service_role;

notify pgrst, 'reload schema';
