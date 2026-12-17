-- Classic Tensor's long work (lib/tensor-project-work.ts): from one of their chats, Tensor works
-- on a project in the background, in that project's own conversation. Kept with the bots' jobs:
-- such a job has no bot, and names the project it is on.
alter table public.tensor_bot_jobs
  alter column bot_id drop not null;

alter table public.tensor_bot_jobs
  add column if not exists task_id uuid references public.tensor_cloud_tasks(id) on delete set null;

comment on column public.tensor_bot_jobs.task_id is
  'The project a classic chat''s work is on (no bot): lib/tensor-project-work.ts.';

notify pgrst, 'reload schema';
