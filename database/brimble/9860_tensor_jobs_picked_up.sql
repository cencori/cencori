-- Work started from a chat (lib/tensor-project-work.ts) outlives the server that follows it: the
-- turn runs on the project's own computer. What is needed to follow it again from another server
-- is kept with the job, with when it was last followed. A deploy used to leave the chat saying
-- "Working…" over work that was done.
alter table public.tensor_bot_jobs
  add column if not exists thread_id text,
  add column if not exists turn_id text,
  add column if not exists turn_key text,
  -- Null for a job no server says it has: one from before this, or a bot's.
  add column if not exists heartbeat_at timestamptz;

create index if not exists tensor_bot_jobs_followed_idx
  on public.tensor_bot_jobs (heartbeat_at) where status = 'running' and heartbeat_at is not null;

notify pgrst, 'reload schema';
