-- What a business spends (lib/studio/expenses.ts): rent, stock, wages, fuel, data. With what came
-- in, it is the month's picture: in, out, what is left, and what is still owed to it.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.studio_expenses (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  amount numeric(14, 2) not null check (amount > 0),
  currency text not null default 'NGN',
  title text not null,
  category text not null default 'other',
  spent_on date not null,
  via text not null default 'cash' check (via in ('cash', 'transfer', 'card', 'other')),
  note text,
  created_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists studio_expenses_project_idx on public.studio_expenses (project_id, spent_on desc);

alter table public.studio_expenses enable row level security;
revoke all on table public.studio_expenses from anon, authenticated;
grant all on table public.studio_expenses to service_role;
