-- Everyone a business deals with (lib/studio/people.ts): customers who wrote on WhatsApp, buyers
-- from its sites, people it booked or invoiced. One row per person per business, by WhatsApp
-- number, with the groups the owner puts them in ("VIP buyers", "JSS2 parents"), when they last
-- wrote (WhatsApp lets a business write freely only within 24 hours of that), and whether they
-- asked to stop getting news.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.studio_people (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  phone text not null,
  name text,
  tags text[] not null default '{}',
  -- Where they came from: whatsapp, site, booking, invoice.
  sources text[] not null default '{}',
  last_wrote_at timestamptz,
  opted_out_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, phone)
);

create index if not exists studio_people_tags_idx on public.studio_people using gin (tags);

-- Reached only by the server, with the service role. A browser never reads this table.
alter table public.studio_people enable row level security;
revoke all on table public.studio_people from anon, authenticated;
grant all on table public.studio_people to service_role;

comment on table public.studio_people is
  'The people a business deals with, by WhatsApp number: groups, when they last wrote, news opt-outs.';
