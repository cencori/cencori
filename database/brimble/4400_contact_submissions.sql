-- Every contact form submission (app/api/contact/route.ts), kept before it is emailed.
--
-- From 2026-08-12 to 2026-12-02 the form emailed hello@cencori.com, which Sendbyte had suppressed
-- after a hard bounce, so every submission failed and nothing was kept. Saving first means an
-- inquiry survives a failed email; email_error says why one was not delivered.
--
-- Only the service role reads or writes it: the route inserts with the admin client.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts; the live build does not
-- read it before then.

create table if not exists public.contact_submissions (
    id uuid primary key default gen_random_uuid(),
    created_at timestamptz not null default now(),
    type text not null default 'general',
    name text not null,
    email text not null,
    company text,
    subject text not null,
    message text not null,
    sent_to text,
    emailed_at timestamptz,
    email_error text
);

create index if not exists contact_submissions_created_at_idx
    on public.contact_submissions (created_at desc);

alter table public.contact_submissions enable row level security;

revoke all on table public.contact_submissions from public;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on table public.contact_submissions from anon, authenticated;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        grant select, insert, update on table public.contact_submissions to service_role;
    end if;
end $$;
