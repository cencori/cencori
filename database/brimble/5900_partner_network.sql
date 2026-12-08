-- Cencori Partner Network (partners.cencori.com, repo cencori/partners).
--
-- Partners sign in with their Cencori account (auth_users); the program's own
-- data lives here, in a schema of its own so PostgREST (which serves only
-- `public`) never exposes it and Supabase's default grants on public don't
-- reach it.
--
-- The portal connects as `partners_portal`: it can use this schema and read
-- an account's id, name and email, nothing else in Cencori's database. The
-- role is created without a password; set one out of band
-- (alter role partners_portal password '…') and give the portal that URL.

do $$
begin
    create role partners_portal login;
exception when duplicate_object then null;
end
$$;

create schema if not exists partners;

-- One application per account. The dashboard opens once Cencori approves it.
create table if not exists partners.applications (
    user_id uuid primary key references public.auth_users (id) on delete cascade,
    full_name text not null,
    company_name text not null,
    company_website text not null default '',
    country text not null,
    partner_type text not null,
    customer_plan text not null,
    status text not null default 'submitted'
        check (status in ('submitted', 'approved', 'rejected')),
    review_note text not null default '',
    reviewed_by uuid references public.auth_users (id) on delete set null,
    reviewed_at timestamptz,
    submitted_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists applications_status_idx
    on partners.applications (status, submitted_at desc);

-- Identity, payout and agreement details, created when an application is approved.
create table if not exists partners.profiles (
    user_id uuid primary key references public.auth_users (id) on delete cascade,
    name text not null default '',
    email text not null default '',
    phone text not null default '',
    partner_type text not null default 'Referral Partner',
    company_website text not null default '',
    country text not null default '',
    payout_method text not null default 'Bank transfer',
    payout_details text not null default '',
    agreement_name text not null default 'Cencori Partner Agreement v1',
    commission_percent text not null default '15',
    commission_period text not null default '12 months',
    verification_status text not null default 'unverified',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Businesses a partner introduces. Cencori moves them past Submitted.
create table if not exists partners.opportunities (
    id text primary key,
    user_id uuid not null references public.auth_users (id) on delete cascade,
    company_name text not null,
    contact_name text not null,
    business_email text not null,
    industry text not null,
    proposed_use_case text not null,
    estimated_value text not null default '',
    description text not null,
    notes jsonb not null default '[]'::jsonb,
    stage text not null default 'Submitted',
    submitted_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists opportunities_user_idx
    on partners.opportunities (user_id, submitted_at desc);

-- A change of payout account waits here until Cencori verifies it.
create table if not exists partners.payout_requests (
    id text primary key,
    user_id uuid not null references public.auth_users (id) on delete cascade,
    payout_method text not null,
    payout_details text not null,
    status text not null default 'Pending verification',
    created_at timestamptz not null default now()
);

create index if not exists payout_requests_user_idx
    on partners.payout_requests (user_id, created_at desc);

revoke all on schema partners from public;
grant usage on schema partners to partners_portal;
grant select, insert, update, delete on all tables in schema partners to partners_portal;

grant usage on schema public to partners_portal;
grant select (id, name, email, "emailVerified") on public.auth_users to partners_portal;
