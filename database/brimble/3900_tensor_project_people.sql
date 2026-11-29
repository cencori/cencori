-- People on a Tensor project (lib/tensor-teams.ts). A project is shared with people one project at
-- a time, instead of an account letting people into all of its projects (3800): someone invited to
-- one project sees that project and nothing else of its owner's.
--
-- The owner still pays for everything done in their projects, and their plan still sets how many
-- people they may share with (Max 5, Ultra 20), counted once each across all their projects.
--
-- Only new tables here, so nothing waits on a lock held on a table already in use (a backup's
-- pg_dump holds one on every table while it runs).

create table if not exists public.tensor_project_members (
  task_id uuid not null references public.tensor_cloud_tasks (id) on delete cascade,
  user_id uuid not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  invited_by uuid,
  joined_at timestamptz not null default now(),
  primary key (task_id, user_id)
);

create index if not exists tensor_project_members_user_idx on public.tensor_project_members (user_id);

-- Invitations to one project, by email. Only a hash of the link's token is kept. owner_id is the
-- project's owner, whose seats the invitation takes until it is accepted, revoked or expired.
create table if not exists public.tensor_project_invites (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tensor_cloud_tasks (id) on delete cascade,
  owner_id uuid not null,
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

create index if not exists tensor_project_invites_task_idx on public.tensor_project_invites (task_id, created_at desc);
create index if not exists tensor_project_invites_owner_idx on public.tensor_project_invites (owner_id);

-- Anyone already in an account-wide team (3800, live for a few hours) keeps what they could open:
-- each of that owner's projects.
insert into public.tensor_project_members (task_id, user_id, role, invited_by, joined_at)
select t.id, m.user_id, m.role, m.invited_by, m.joined_at
from public.tensor_team_members m
join public.tensor_cloud_tasks t on t.user_id = m.team_id and t.status <> 'deleted' and t.project_name is not null
on conflict do nothing;

alter table public.tensor_project_members enable row level security;
revoke all on table public.tensor_project_members from anon, authenticated;
grant all on table public.tensor_project_members to service_role;

alter table public.tensor_project_invites enable row level security;
revoke all on table public.tensor_project_invites from anon, authenticated;
grant all on table public.tensor_project_invites to service_role;

comment on table public.tensor_project_members is 'People a Tensor project is shared with, besides its owner.';
comment on table public.tensor_project_invites is 'Invitations to a Tensor project, by email; only a hash of each link''s token is kept.';
