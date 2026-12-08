-- A bot's computer is not a project (lib/tensor-bot-computer.ts): it is the bot's own machine, and
-- the projects it works on are folders on it. Both are rows of tensor_cloud_tasks, told apart here.
--
-- "One running project per person" (3800_tensor_teams.sql) was for a person working in one
-- project at a time. Bots each work on their own computer at once, so it holds for projects only:
-- a bot's computer runs beside the others and beside the person's own project.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_cloud_tasks add column if not exists kind text not null default 'project';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tensor_cloud_tasks_kind_check') then
    alter table public.tensor_cloud_tasks add constraint tensor_cloud_tasks_kind_check check (kind in ('project', 'computer'));
  end if;
end $$;

-- Bots' computers made before this.
update public.tensor_cloud_tasks t
set kind = 'computer'
from public.tensor_bots b
where b.task_id = t.id and t.kind <> 'computer';

drop index if exists public.tensor_cloud_tasks_one_running_per_person_idx;
create unique index if not exists tensor_cloud_tasks_one_running_project_per_person_idx
  on public.tensor_cloud_tasks ((coalesce(running_for, user_id)))
  where status in ('creating', 'ready') and kind = 'project';

comment on column public.tensor_cloud_tasks.kind is 'project: something being built; computer: a bot''s own machine, holding projects as folders.';
