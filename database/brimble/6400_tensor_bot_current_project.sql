-- What a bot is working on (lib/tensor-bot-projects.ts). A bot works on its own computer, or on
-- one of its owner's projects: the one they named ("let's work on Nigeria"), made for it ("build me
-- a booking site") or picked in the panel beside its conversation. Its work and that panel follow.
--
--   tensor_bots.current_task_id         the project it is on; null is its own computer.
--   tensor_bot_projects.chat_id         its chat inside each project it works on, where its jobs
--                                       there run, so the project's history shows what it did.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Only adds columns; the
-- build that is live while it runs does not read them.

alter table public.tensor_bots
  add column if not exists current_task_id uuid references public.tensor_cloud_tasks(id) on delete set null;

alter table public.tensor_bot_projects
  add column if not exists chat_id uuid references public.tensor_cloud_chats(id) on delete set null;

comment on column public.tensor_bots.current_task_id is 'The project the bot is working on now; null is its own computer.';
comment on column public.tensor_bot_projects.chat_id is 'The bot''s chat inside that project, where its jobs there run.';
