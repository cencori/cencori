-- Tensor's two dashboards on the web (lib/tensor-dashboards.ts): the bots one (a rail of bots, each
-- with its conversation and computer) and the classic one (projects and their chats). Someone on
-- the bots preview switches between them; which one they are on is kept here, so it follows them
-- to any browser. How they use each is kept too, to learn which one people use and come back to.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create table if not exists public.tensor_dashboards (
  user_id uuid primary key,
  dashboard text not null check (dashboard in ('bots', 'classic')),
  chosen_at timestamptz not null default now()
);

-- What happened on a dashboard:
--   open     a page of it was opened (detail.path)
--   switch   they moved to this dashboard from the other (detail.from)
--   active   a minute in which they did something on it (typed, clicked, scrolled)
--   message  they sent a message from it (detail.where: bot, group, chat or project)
create table if not exists public.tensor_dashboard_events (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  dashboard text not null check (dashboard in ('bots', 'classic')),
  kind text not null check (kind in ('open', 'switch', 'active', 'message')),
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);

create index if not exists tensor_dashboard_events_user_idx on public.tensor_dashboard_events (user_id, at desc);
create index if not exists tensor_dashboard_events_at_idx on public.tensor_dashboard_events (at desc);

alter table public.tensor_dashboards enable row level security;
alter table public.tensor_dashboard_events enable row level security;
revoke all on table public.tensor_dashboards from anon, authenticated;
revoke all on table public.tensor_dashboard_events from anon, authenticated;
grant all on table public.tensor_dashboards to service_role;
grant all on table public.tensor_dashboard_events to service_role;

-- Each person's use of each dashboard: how long they were active on it, how much they did there,
-- how often they chose it, and the one they are on now. "Stayed" is the share of their active time
-- spent on it: the one they keep coming back to.
create or replace view public.tensor_dashboard_usage as
with totals as (
  select
    user_id,
    dashboard,
    count(*) filter (where kind = 'active') as active_minutes,
    count(*) filter (where kind = 'message') as messages,
    count(*) filter (where kind = 'open') as pages_opened,
    count(*) filter (where kind = 'switch') as times_chosen,
    count(distinct (at at time zone 'utc')::date) filter (where kind = 'active') as days_active,
    min(at) as first_seen,
    max(at) as last_seen
  from public.tensor_dashboard_events
  group by user_id, dashboard
)
select
  totals.*,
  round(100.0 * totals.active_minutes / nullif(sum(totals.active_minutes) over (partition by totals.user_id), 0), 1) as stayed_percent,
  coalesce(chosen.dashboard = totals.dashboard, totals.dashboard = 'bots') as on_it_now
from totals
left join public.tensor_dashboards chosen on chosen.user_id = totals.user_id;

-- The same, for everyone at once: the two dashboards side by side.
create or replace view public.tensor_dashboard_overview as
select
  dashboard,
  count(distinct user_id) as people,
  sum(active_minutes) as active_minutes,
  sum(messages) as messages,
  sum(times_chosen) as times_chosen,
  count(*) filter (where on_it_now) as on_it_now,
  round(avg(stayed_percent), 1) as average_stayed_percent
from public.tensor_dashboard_usage
group by dashboard;

revoke all on table public.tensor_dashboard_usage from anon, authenticated;
revoke all on table public.tensor_dashboard_overview from anon, authenticated;
grant select on table public.tensor_dashboard_usage to service_role;
grant select on table public.tensor_dashboard_overview to service_role;

comment on table public.tensor_dashboards is 'Which of Tensor''s two web dashboards (bots or classic) each person is on.';
comment on table public.tensor_dashboard_events is 'How people use each of Tensor''s two web dashboards: pages opened, switches, active minutes, messages.';
