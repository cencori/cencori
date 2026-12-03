-- Research asked for in a conversation outside Tensor's chats (lib/tensor-research-elsewhere.ts):
-- a Dayroom thread or a Quality comment thread. Such a run belongs to that conversation
-- (`elsewhere`, e.g. "dayroom:<installation>:<room>:<thread root>" or "quality:<task>:<thread>"),
-- and its bottom line is posted there when it is done, with a link to the whole report.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_chat_research_runs add column if not exists elsewhere text;

alter table public.tensor_chat_research_runs drop constraint if exists tensor_chat_research_runs_chat_check;
alter table public.tensor_chat_research_runs
  add constraint tensor_chat_research_runs_chat_check
  check (chat_id is not null or cloud_chat_id is not null or elsewhere is not null);

create index if not exists tensor_chat_research_runs_elsewhere_idx
  on public.tensor_chat_research_runs (elsewhere, created_at desc)
  where elsewhere is not null;
