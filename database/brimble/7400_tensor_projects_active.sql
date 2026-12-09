-- When a project was last in use (lib/tensor-cloud-tasks.ts isActiveProject): opened, moved onto a
-- bot's computer, or worked on. What an account can have going at once counts only projects in use
-- in the last week; one untouched for seven days is inactive, and counts again once it is used.
-- A bot's own computer is the bot's, never one of these.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_cloud_tasks add column if not exists active_at timestamptz;
update public.tensor_cloud_tasks set active_at = coalesce(updated_at, created_at) where active_at is null;
alter table public.tensor_cloud_tasks alter column active_at set default now();
