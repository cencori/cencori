-- Projects living on a bot's computer (lib/tensor-bot-computer.ts). A bot has one computer, and the
-- projects it works on are folders on it: moved in from GitHub, from their own machine, from an
-- upload, or started there. The project keeps its row, so its chats, publishing and GitHub stay
-- its own; these say where its files are now.
--
--   host_task_id   the bot's computer (that bot's own project row) the project lives on; null is
--                  a project on a machine of its own, as before.
--   folder         where, under the computer's workspace (/data/repo): "projects/<name>".
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Only adds columns; the
-- build that is live while it runs does not read them.

alter table public.tensor_cloud_tasks
  add column if not exists host_task_id uuid references public.tensor_cloud_tasks(id) on delete set null,
  add column if not exists folder text;

create index if not exists tensor_cloud_tasks_host_idx on public.tensor_cloud_tasks (host_task_id) where host_task_id is not null;

comment on column public.tensor_cloud_tasks.host_task_id is 'The bot''s computer this project lives on; null is a machine of its own.';
comment on column public.tensor_cloud_tasks.folder is 'Its folder on that computer, under /data/repo.';
