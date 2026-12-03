-- What a research run in a plain chat writes (lib/tensor-research.ts): the research brief Tensor
-- writes by default, or the academic version (a literature review in the standard structure and
-- the person's citation style), written only when the person asks for it outright.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_chat_research_runs add column if not exists format text not null default 'brief';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tensor_chat_research_runs_format_check') then
    alter table public.tensor_chat_research_runs
      add constraint tensor_chat_research_runs_format_check check (format in ('brief', 'academic'));
  end if;
end $$;
