-- Tensor's bots (lib/tensor-bots.ts). A bot is an always-on assistant someone keeps, like a person
-- they work with: a name and a face, a role and a personality in their own words, the abilities it
-- has (research, a computer, customers, money, a team, outside agents), and one conversation that
-- never ends. Tensor itself is everyone's first bot. A business is no longer a kind of project:
-- running one is what a bot with the customers and money abilities does.
--
--   kind tensor   Tensor itself: its conversation is a plain chat (plain_chat_id).
--   kind bot      one someone made: its conversation is the home chat (chat_id) of its own
--                 project (task_id), the computer where it works and keeps its files.
--
-- Bots work on projects: their own, and any others they are linked to (tensor_bot_projects).
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Only adds tables and
-- rows; the build that is live while it runs does not read them.

create table if not exists public.tensor_bots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  kind text not null default 'bot' check (kind in ('tensor', 'bot')),
  name text not null,
  -- What it is for, as its owner put it ("front desk at Thehouze", "my research assistant").
  role text,
  -- How it talks and works, as its owner put it.
  personality text,
  avatar_url text,
  -- research, computer, customers, money, team, outside_agents
  abilities text[] not null default '{}',
  task_id uuid references public.tensor_cloud_tasks(id) on delete set null,
  chat_id uuid references public.tensor_cloud_chats(id) on delete set null,
  plain_chat_id uuid references public.tensor_chats(id) on delete set null,
  -- The Studio employee that speaks for it to customers, when it has the customers ability.
  agent_id uuid references public.agents(id) on delete set null,
  position integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists tensor_bots_one_tensor_idx on public.tensor_bots (user_id) where kind = 'tensor';
create unique index if not exists tensor_bots_task_idx on public.tensor_bots (task_id) where task_id is not null;
create index if not exists tensor_bots_user_idx on public.tensor_bots (user_id, position, created_at);

create table if not exists public.tensor_bot_projects (
  bot_id uuid not null references public.tensor_bots(id) on delete cascade,
  task_id uuid not null references public.tensor_cloud_tasks(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (bot_id, task_id)
);

create index if not exists tensor_bot_projects_task_idx on public.tensor_bot_projects (task_id);

-- Reached only by the server, with the service role. A browser never reads these tables.
alter table public.tensor_bots enable row level security;
revoke all on table public.tensor_bots from anon, authenticated;
grant all on table public.tensor_bots to service_role;
alter table public.tensor_bot_projects enable row level security;
revoke all on table public.tensor_bot_projects from anon, authenticated;
grant all on table public.tensor_bot_projects to service_role;

comment on table public.tensor_bots is 'Always-on assistants a person keeps in Tensor, each with one endless conversation.';
comment on table public.tensor_bot_projects is 'The projects each bot works on.';

-- Every business set up so far becomes a bot: its employee's name, its home chat as its one
-- conversation, and the abilities a business has.
insert into public.tensor_bots (user_id, kind, name, role, abilities, task_id, chat_id, agent_id)
select b.user_id,
       'bot',
       coalesce(nullif(a.name, ''), 'Tensor'),
       'Front desk at ' || o.name,
       array['customers', 'money', 'research', 'computer'],
       b.task_id,
       b.home_chat_id,
       b.agent_id
from public.tensor_project_businesses b
join public.organizations o on o.id = b.organization_id
left join public.agents a on a.id = b.agent_id
on conflict do nothing;
