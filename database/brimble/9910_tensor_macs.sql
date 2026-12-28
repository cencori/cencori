-- Work Tensor does on a person's own computer, through the desktop app (lib/tensor-mac-work.ts).
-- A computer is here only while they have it turned on there: its name, the folders they added to
-- the app (names only, never where they are on it), and when it was last heard from.
create table if not exists public.tensor_macs (
  -- Made by the desktop app, one for each account on each computer.
  id uuid primary key,
  user_id uuid not null,
  name text not null,
  system text not null check (system in ('mac', 'windows', 'linux')),
  folders jsonb not null default '[]'::jsonb,
  seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists tensor_macs_user_idx on public.tensor_macs (user_id);

alter table public.tensor_macs enable row level security;
revoke all on table public.tensor_macs from anon, authenticated;
grant all on table public.tensor_macs to service_role;

-- Such a job is kept with the others: whose computer it is on, in which folder, and when the
-- computer took it (null while it has not).
alter table public.tensor_bot_jobs
  add column if not exists mac_id uuid,
  add column if not exists mac_folder text,
  add column if not exists mac_taken_at timestamptz;
create index if not exists tensor_bot_jobs_mac_idx on public.tensor_bot_jobs (mac_id, started_at) where mac_id is not null and status = 'running';

notify pgrst, 'reload schema';
