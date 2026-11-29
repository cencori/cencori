-- Teams on Tensor (lib/tensor-teams.ts). A team is an account and the people it has let in: the
-- account owns the team's projects and pays for them, as it does for its own, and its members work
-- in those projects. A team's id is its owner's user id, which Quality's partner workspaces already
-- use (lib/tensor-quality.ts), so nothing that keys by the owner changes.
--
-- Teams come with the Max and Ultra plans (5 and 20 members). Each member sees the team's
-- projects and their own chats in them, and runs one project of their own at a time.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts; the live build does not
-- read these until it is deployed.

-- A team's name, set by its owner. A team with no row here is named after its owner.
create table if not exists public.tensor_teams (
  id uuid primary key,
  name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The people a team has let in, besides its owner (who is never a row here).
create table if not exists public.tensor_team_members (
  team_id uuid not null,
  user_id uuid not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  invited_by uuid,
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id),
  check (team_id <> user_id)
);

create index if not exists tensor_team_members_user_idx on public.tensor_team_members (user_id);

-- Invitations by email. Only a hash of the link's token is kept; the link is sent once.
create table if not exists public.tensor_team_invites (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  email text not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  token_sha256 text not null unique,
  invited_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz
);

create index if not exists tensor_team_invites_team_idx
  on public.tensor_team_invites (team_id, created_at desc);

-- Who has a project running. A team's projects belong to its owner, so "one running project per
-- account" would have one member's project stop another's; it is one per person who opened it.
-- Null for projects opened before teams, which count for their owner as they always did.
alter table public.tensor_cloud_tasks add column if not exists running_for uuid;

drop index if exists public.tensor_cloud_tasks_one_running_idx;
create unique index if not exists tensor_cloud_tasks_one_running_per_person_idx
  on public.tensor_cloud_tasks ((coalesce(running_for, user_id)))
  where status in ('creating', 'ready');

-- Reached only by the server, with the service role. A browser never reads these tables.
alter table public.tensor_teams enable row level security;
revoke all on table public.tensor_teams from anon, authenticated;
grant all on table public.tensor_teams to service_role;

alter table public.tensor_team_members enable row level security;
revoke all on table public.tensor_team_members from anon, authenticated;
grant all on table public.tensor_team_members to service_role;

alter table public.tensor_team_invites enable row level security;
revoke all on table public.tensor_team_invites from anon, authenticated;
grant all on table public.tensor_team_invites to service_role;

comment on table public.tensor_teams is 'A Tensor team: an account (whose id it shares) and the people it has let into its projects.';
comment on table public.tensor_team_members is 'The members of a Tensor team, besides its owner.';
comment on table public.tensor_team_invites is 'Invitations to a Tensor team, by email; only a hash of each link''s token is kept.';
