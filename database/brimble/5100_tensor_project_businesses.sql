-- A Tensor project that is a business (lib/tensor-business.ts). The business itself is Studio's:
-- a business organization with its project and employee (lib/studio/create-business.ts), whose
-- appointment book, clients, money and brief Tensor reads and changes from the project's chat.
-- One business per Tensor project; a business belongs to one Tensor project.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.tensor_project_businesses (
  task_id uuid primary key references public.tensor_cloud_tasks(id) on delete cascade,
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  -- Studio's project for the business, where everything of it is kept.
  project_id uuid not null references public.projects(id) on delete cascade,
  -- Its employee, the agent that will answer customers.
  agent_id uuid references public.agents(id) on delete set null,
  -- Who set it up, its owner.
  user_id uuid not null,
  kind text not null,
  created_at timestamptz not null default now()
);

-- Reached only by the server, with the service role. A browser never reads this table.
alter table public.tensor_project_businesses enable row level security;
revoke all on table public.tensor_project_businesses from anon, authenticated;
grant all on table public.tensor_project_businesses to service_role;

comment on table public.tensor_project_businesses is
  'The Studio business a Tensor project runs, set up from its chat.';
