-- The Tensor API (lib/tensor-api.ts): someone else's product makes projects in a Tensor account,
-- has Tensor build them, publishes them and takes their code, with a key instead of a signed-in
-- browser. Keys belong to an account; what they do is billed to it as work on the website is.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.tensor_api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text not null,
  -- sha256 of the key; the key itself is shown once, when it is made.
  key_hash text not null unique,
  last4 text not null,
  -- Where turn.completed / turn.failed are sent, and the secret they are signed with (sealed).
  webhook_url text,
  webhook_secret_sealed text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists tensor_api_keys_user_idx on public.tensor_api_keys (user_id) where revoked_at is null;

-- Reached only by the server, with the service role.
alter table public.tensor_api_keys enable row level security;

-- A project made through a key: kept apart from the website's (its own limits, never put to sleep
-- for a project opened on the website, nor the other way round), and published without Tensor's
-- badge. The key stays on record after it is revoked.
alter table public.tensor_cloud_tasks add column if not exists api_key_id uuid references public.tensor_api_keys(id);
create index if not exists tensor_cloud_tasks_api_key_idx on public.tensor_cloud_tasks (user_id, api_key_id) where api_key_id is not null;

-- One running project per person is the website's rule; API projects have their own (lib/tensor-api.ts).
drop index if exists public.tensor_cloud_tasks_one_running_project_per_person_idx;
create unique index if not exists tensor_cloud_tasks_one_running_project_per_person_idx
  on public.tensor_cloud_tasks ((coalesce(running_for, user_id)))
  where status in ('creating', 'ready') and kind = 'project' and api_key_id is null;

-- Which key asked for a turn, so its webhook hears how it ended.
alter table public.tensor_cloud_background_turns add column if not exists api_key_id uuid references public.tensor_api_keys(id);
