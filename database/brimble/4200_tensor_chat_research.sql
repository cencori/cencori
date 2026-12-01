-- Research inside a plain chat (lib/tensor-research.ts). When someone says yes to Tensor's offer
-- to go deeper, the research runs in a sandbox of its own that nobody sees: no project, no
-- preview. Its progress and its report come back into the same chat, and the sandbox is destroyed
-- when the run ends. A row is one run, from the yes until the report is in the chat, so a server
-- that restarts mid-run can still follow the run to its end and close its usage reservation.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

-- What a task is for. A research workspace is a task like any other to the sandbox, the gateway
-- and the inference route (its credential is a task token), but it is never listed as a project
-- or a chat, never counted against the projects an account may keep, and never takes the
-- person's one running project slot: its running_for is its own id.
alter table public.tensor_cloud_tasks add column if not exists purpose text not null default 'project';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tensor_cloud_tasks_purpose_check') then
    alter table public.tensor_cloud_tasks
      add constraint tensor_cloud_tasks_purpose_check check (purpose in ('project', 'research'));
  end if;
end $$;

create table if not exists public.tensor_chat_research_runs (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  user_id uuid not null,
  -- The question as the person would put it, and the brief the research starts from.
  question text not null,
  brief text not null,
  -- A run that carries on from an earlier one starts with that run's sources.
  follows_run_id uuid references public.tensor_chat_research_runs(id) on delete set null,
  -- queued: just asked for; waiting: Tensor is busy elsewhere for this account; starting: the
  -- sandbox is being made; researching: the turn is under way; then how it ended.
  status text not null default 'queued'
    check (status in ('queued', 'waiting', 'starting', 'researching', 'completed', 'failed', 'stopped')),
  -- What it has done so far, newest last, and its running counts (searches, papers, citations).
  steps jsonb not null default '[]'::jsonb,
  stats jsonb not null default '{}'::jsonb,
  -- Its hidden workspace while it runs, the runtime's conversation and turn, and the usage
  -- reservation's key while it is open.
  task_id uuid references public.tensor_cloud_tasks(id) on delete set null,
  thread_id text,
  turn_id text,
  turn_key uuid,
  -- What it produced: the report (also posted as a message in the chat), the source ledger and
  -- the BibTeX, and the message the report was posted as.
  report text,
  sources text,
  bibliography text,
  report_message_id uuid references public.tensor_chat_messages(id) on delete set null,
  error text,
  stop_requested boolean not null default false,
  created_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists tensor_chat_research_runs_chat_idx
  on public.tensor_chat_research_runs (chat_id, created_at desc);
create index if not exists tensor_chat_research_runs_open_idx
  on public.tensor_chat_research_runs (status)
  where status in ('queued', 'waiting', 'starting', 'researching');

-- Reached only by the server, with the service role. A browser never reads this table.
alter table public.tensor_chat_research_runs enable row level security;
revoke all on table public.tensor_chat_research_runs from anon, authenticated;
grant all on table public.tensor_chat_research_runs to service_role;

comment on table public.tensor_chat_research_runs is
  'Research Tensor runs from a plain chat, in a hidden sandbox, with its progress and report.';
