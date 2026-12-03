-- Whether a research run is not counted against the month's runs (lib/tensor-research.ts): the
-- first academic version of each piece of research in a chat is free; later ones (another style,
-- another length) count like any run. Rewrites made before this are the free ones.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_chat_research_runs add column if not exists free boolean not null default false;
update public.tensor_chat_research_runs set free = true where rewrites_run_id is not null and free = false;
