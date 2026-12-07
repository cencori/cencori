-- A bot's own copy of a project that lives on another bot's computer (lib/tensor-bot-computer.ts).
-- Two bots work on one project the way teammates do: through its GitHub repository, each with a
-- clone on its own computer, on a branch of its own, and pull requests between them. The project
-- keeps one home (tensor_cloud_tasks.host_task_id); these are the other copies.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Only adds a table; the
-- build that is live while it runs does not read it.

create table if not exists public.tensor_project_copies (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.tensor_cloud_tasks(id) on delete cascade,
  -- The bot's computer (that bot's own project row) the copy is on.
  host_task_id uuid not null references public.tensor_cloud_tasks(id) on delete cascade,
  bot_id uuid references public.tensor_bots(id) on delete cascade,
  user_id uuid not null,
  -- Where, under the computer's workspace (/data/repo), and the branch it works on.
  folder text not null,
  branch text not null,
  created_at timestamptz not null default now(),
  unique (project_id, host_task_id)
);

create index if not exists tensor_project_copies_host_idx on public.tensor_project_copies (host_task_id);

alter table public.tensor_project_copies enable row level security;
revoke all on table public.tensor_project_copies from anon, authenticated;
grant all on table public.tensor_project_copies to service_role;

comment on table public.tensor_project_copies is 'A bot''s own clone of a project that lives on another bot''s computer, on a branch of its own.';
