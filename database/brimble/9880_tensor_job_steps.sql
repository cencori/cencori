-- What work started from a chat has done so far (lib/tensor-work-steps.ts): what Tensor said on the
-- way, the commands it ran and the files it changed, without their contents, for the chat to show
-- it happening. Never a command's output or a file's words.
alter table public.tensor_bot_jobs add column if not exists steps jsonb;

notify pgrst, 'reload schema';
