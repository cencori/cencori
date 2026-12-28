-- Videos made with POST /v1/videos (lib/video/jobs.ts). A video takes minutes, so the request that
-- starts it is not the one that is charged: hold_usd is kept back from the organization's credits
-- while it is being made, and settled_at says its charge was taken, once.
create table if not exists public.video_generations (
  id text primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null,
  upstream_id text,
  own_key boolean not null default false,
  model text not null,
  seconds integer not null,
  resolution text not null,
  ratio text not null,
  audio boolean not null default true,
  from_video boolean not null default false,
  status text not null default 'queued' check (status in ('queued', 'in_progress', 'completed', 'failed')),
  hold_usd numeric not null default 0,
  charge_usd numeric,
  error text,
  -- What the charge and the log row need from the request that started it. Cleared when settled.
  request jsonb,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists video_generations_open_idx on public.video_generations (organization_id, created_at) where settled_at is null;
create index if not exists video_generations_project_idx on public.video_generations (project_id, created_at desc);

alter table public.video_generations enable row level security;
revoke all on table public.video_generations from anon, authenticated;
grant all on table public.video_generations to service_role;

notify pgrst, 'reload schema';
