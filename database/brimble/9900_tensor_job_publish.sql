-- Whether they asked for the site this work is on to be put online (lib/tensor-may-publish.ts).
-- False: the project's own computer may not publish it for the first time during this work.
-- Null: work started before this was asked.
alter table public.tensor_bot_jobs add column if not exists may_publish boolean;

notify pgrst, 'reload schema';
