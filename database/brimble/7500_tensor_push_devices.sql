-- The phones a person signed in to Tensor on, by their Expo push token (lib/tensor-push.ts): a bot's
-- answer they did not wait for, work it finished, or a scheduled message reaches them there.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create table if not exists public.tensor_push_devices (
  token text primary key check (char_length(token) <= 200),
  user_id uuid not null,
  platform text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tensor_push_devices_user_idx on public.tensor_push_devices (user_id);

alter table public.tensor_push_devices enable row level security;
revoke all on table public.tensor_push_devices from anon, authenticated;
grant all on table public.tensor_push_devices to service_role;

comment on table public.tensor_push_devices is 'Phones signed in to Tensor, by Expo push token: where a bot reaches its person when they are away.';
