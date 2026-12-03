-- Research from a project's chat as from a plain one (lib/tensor-research.ts): a run belongs to a
-- plain chat (chat_id) or to a project chat (cloud_chat_id), and is shown there by its card.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_chat_research_runs alter column chat_id drop not null;
alter table public.tensor_chat_research_runs
  add column if not exists cloud_chat_id uuid references public.tensor_cloud_chats(id) on delete cascade;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tensor_chat_research_runs_chat_check') then
    alter table public.tensor_chat_research_runs
      add constraint tensor_chat_research_runs_chat_check check (chat_id is not null or cloud_chat_id is not null);
  end if;
end $$;
create index if not exists tensor_chat_research_runs_cloud_chat_idx
  on public.tensor_chat_research_runs (cloud_chat_id, created_at desc)
  where cloud_chat_id is not null;
