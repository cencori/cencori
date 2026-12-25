-- How each person asked Tensor to tell them about new email (lib/tensor-mail-alerts.ts), set by
-- telling Tensor. No row: only what matters, for a Gmail they connected.
create table if not exists public.tensor_mail_wishes (
  user_id uuid primary key,
  -- "every" (as it comes) or "important"; off is a row in tensor_mail_off.
  mode text not null default 'important' check (mode in ('every', 'important')),
  -- Which ones and how, in their own words.
  wish text,
  updated_at timestamptz not null default now()
);
alter table public.tensor_mail_wishes enable row level security;
revoke all on table public.tensor_mail_wishes from anon, authenticated;
grant all on table public.tensor_mail_wishes to service_role;

-- Mailboxes whose app sends no word of new mail (Zoho Mail), looked at every few minutes for the
-- people who asked to be told: the newest email already seen, and the account to ask for.
create table if not exists public.tensor_mail_polls (
  connection_id uuid primary key,
  user_id uuid not null,
  account_id text not null,
  mailbox text,
  region text,
  last_mail_at timestamptz not null default now(),
  checked_at timestamptz not null default now()
);
create index if not exists tensor_mail_polls_user_idx on public.tensor_mail_polls (user_id);
alter table public.tensor_mail_polls enable row level security;
revoke all on table public.tensor_mail_polls from anon, authenticated;
grant all on table public.tensor_mail_polls to service_role;

notify pgrst, 'reload schema';
