-- 8300 created agent_run_schedules without a grant, so the app (service_role)
-- got "permission denied" on it. Same grant as the other server-only tables.
grant all on table public.agent_run_schedules to service_role;
