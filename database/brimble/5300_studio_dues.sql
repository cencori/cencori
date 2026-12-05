-- Money a business is owed, and what it quoted (lib/studio/dues.ts): one row a quote becomes an
-- invoice on, then a receipt as it is paid. Any trade: a carpenter's quote and its deposit, a
-- school's term fees, a clinic's bill, a shop's credit. A business is a Studio project; Tensor
-- runs it from a project's chat (lib/tensor-business.ts).
--
-- The money is never held by Cencori: payments are bank transfers into the business's own
-- account, confirmed by the owner (lib/embedded/transfers.ts), or cash the owner records.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.studio_dues (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- quote: offered, not yet agreed; invoice: owed.
  kind text not null check (kind in ('quote', 'invoice')),
  -- Per business and kind: QT-0001, INV-0001. A quote that becomes an invoice keeps its quote number.
  number text not null,
  quote_number text,
  -- Who it is for: a name, and their WhatsApp (digits, with country code) when known.
  person_name text not null,
  person_phone text,
  title text not null,
  -- [{ name, quantity, unit_price }]; total is their sum, or what was agreed when there are none.
  items jsonb not null default '[]'::jsonb,
  total numeric(14, 2) not null check (total > 0),
  currency text not null default 'NGN',
  paid numeric(14, 2) not null default 0 check (paid >= 0),
  -- [{ amount, at, via: transfer | cash | other, reference, note }]
  payments jsonb not null default '[]'::jsonb,
  due_on date,
  -- quote: waiting for a yes; declined; open: owed, nothing or part paid; paid; cancelled.
  status text not null default 'open' check (status in ('quote', 'declined', 'open', 'paid', 'cancelled')),
  notes text,
  -- The document's public link (/d/<token>): the quote, the invoice or the receipt, as it stands.
  share_token text not null unique,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  accepted_at timestamptz,
  unique (project_id, number)
);

create index if not exists studio_dues_project_idx on public.studio_dues (project_id, status, created_at desc);
create index if not exists studio_dues_phone_idx on public.studio_dues (project_id, person_phone) where person_phone is not null;

-- Reached only by the server, with the service role. A browser never reads this table.
alter table public.studio_dues enable row level security;
revoke all on table public.studio_dues from anon, authenticated;
grant all on table public.studio_dues to service_role;

comment on table public.studio_dues is
  'Quotes and money owed to a business, and the payments against them. Never money held by Cencori.';
