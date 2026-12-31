-- Work on a person's own computer, asked for from wherever they talk to Tensor (lib/tensor-mac-work.ts).
-- `anywhere`: they turned that on, on the computer itself; without it, only the app there starts work.
alter table public.tensor_macs
  add column if not exists anywhere boolean not null default false;

-- What a job left for their yes (an id the computer knows it by, why, and the command as they are
-- shown it), emptied once they said yes; and, on the job that does it, the ids they said yes to.
-- The computer runs what it kept under those ids, never a command from here.
alter table public.tensor_bot_jobs
  add column if not exists mac_held jsonb,
  add column if not exists mac_approved jsonb;

notify pgrst, 'reload schema';
