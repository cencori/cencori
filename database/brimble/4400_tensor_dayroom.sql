-- Tensor in Dayroom (lib/tensor-dayroom.ts, lib/tensor-dayroom-inbox.ts): Tensor installed in a
-- Dayroom workspace as its own agent, answering in the rooms the workspace's owner approved.
--
-- The Tensor account that connected it pays for everyone in those rooms (Bola, 2026-12-01). Each
-- room works on one of that account's projects. Messages for Tensor are kept once per event
-- (Dayroom delivers at least once) and taken up by a background turn (3600), as Quality's
-- comments are (3610).
--
-- A table of its own (see 2700). Applied once by scripts/brimble-apply-sql.mjs before a deploy
-- starts; the live build does not read it.

create table if not exists public.tensor_dayroom_installations (
  installation_id text primary key,
  workspace_id text not null,
  -- The Tensor account that connected Dayroom: its plan pays, its projects are worked on.
  user_id uuid not null,
  workspace_name text,
  -- Tensor's own id in the workspace, from /me: its messages are never answered.
  agent_id text,
  scope text,
  -- The installation's access token and when it runs out, sealed (sealForUser).
  sealed_token text,
  -- The webhook's signing secret, sealed.
  sealed_webhook_secret text,
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tensor_dayroom_installations_user_idx
  on public.tensor_dayroom_installations (user_id);

-- Which project each approved room works on. A room with no row asks first.
create table if not exists public.tensor_dayroom_rooms (
  installation_id text not null references public.tensor_dayroom_installations(installation_id) on delete cascade,
  room_id text not null,
  room_name text,
  task_id uuid references public.tensor_cloud_tasks(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (installation_id, room_id)
);

create table if not exists public.tensor_dayroom_messages (
  -- Dayroom's event id: the same on every retry of one delivery.
  event_id text primary key,
  installation_id text not null references public.tensor_dayroom_installations(installation_id) on delete cascade,
  user_id uuid not null,
  room_id text not null,
  message_id text not null,
  -- The thread Tensor answers in: the message's own thread, or one started under it.
  thread_root_id text not null,
  author_id text,
  author_name text,
  content text not null,
  -- The room's project when the message came; null when the room had none yet.
  task_id uuid references public.tensor_cloud_tasks(id) on delete cascade,
  -- The background turn that took it up; null while it waits.
  background_turn_id uuid references public.tensor_cloud_background_turns(id) on delete set null,
  -- Why it needed no turn (answered without one, or nothing to do); null while it waits.
  handled text,
  received_at timestamptz not null default now()
);

create index if not exists tensor_dayroom_messages_waiting_idx
  on public.tensor_dayroom_messages (task_id, received_at)
  where background_turn_id is null and handled is null;

create index if not exists tensor_dayroom_messages_thread_idx
  on public.tensor_dayroom_messages (installation_id, room_id, thread_root_id);

-- Reached only by the server, with the service role. A browser never reads these tables.
alter table public.tensor_dayroom_installations enable row level security;
alter table public.tensor_dayroom_rooms enable row level security;
alter table public.tensor_dayroom_messages enable row level security;
revoke all on table public.tensor_dayroom_installations from anon, authenticated;
revoke all on table public.tensor_dayroom_rooms from anon, authenticated;
revoke all on table public.tensor_dayroom_messages from anon, authenticated;
grant all on table public.tensor_dayroom_installations to service_role;
grant all on table public.tensor_dayroom_rooms to service_role;
grant all on table public.tensor_dayroom_messages to service_role;

comment on table public.tensor_dayroom_installations is
  'Tensor installed as an agent in a Dayroom workspace: the Tensor account that pays, and its sealed access.';
comment on table public.tensor_dayroom_rooms is
  'Which Tensor project each approved Dayroom room works on.';
comment on table public.tensor_dayroom_messages is
  'Messages for Tensor in Dayroom rooms, waiting for or taken up by a background turn.';
