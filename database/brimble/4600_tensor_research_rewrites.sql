-- An academic version written from research already done in the chat (lib/tensor-research.ts):
-- the run it rewrites. Such a run does not search again and is not counted against the month's
-- runs; an academic piece on a new question is a full run, has none, and counts.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_chat_research_runs
  add column if not exists rewrites_run_id uuid references public.tensor_chat_research_runs(id) on delete set null;
