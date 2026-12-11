-- Agent runs on a schedule (lib/embedded/run-schedules.ts): a five-field cron in
-- an IANA time zone starts a run of the agent with a fixed input. A run that
-- calls the caller's own tools pauses and sends action.required, like any run.
CREATE TABLE IF NOT EXISTS public.agent_run_schedules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
    tenant_id uuid NULL REFERENCES public.platform_tenants(id) ON DELETE CASCADE,
    installation_id uuid NULL REFERENCES public.agent_installations(id) ON DELETE CASCADE,
    external_user_id text NULL,
    name text NULL,
    cron text NOT NULL,
    timezone text NOT NULL DEFAULT 'UTC',
    input jsonb NOT NULL DEFAULT '{}'::jsonb,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    enabled boolean NOT NULL DEFAULT true,
    -- Tries after a failed run (0-3), each about ten minutes later.
    max_retries integer NOT NULL DEFAULT 0 CHECK (max_retries BETWEEN 0 AND 3),
    retry_attempt integer NOT NULL DEFAULT 0,
    next_run_at timestamptz NULL,
    last_run_at timestamptz NULL,
    last_run_id uuid NULL,
    last_status text NULL,
    last_error text NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_run_schedules_due ON public.agent_run_schedules(next_run_at) WHERE enabled;
CREATE INDEX IF NOT EXISTS idx_agent_run_schedules_agent ON public.agent_run_schedules(project_id, agent_id);
ALTER TABLE public.agent_run_schedules ENABLE ROW LEVEL SECURITY;

-- Which schedule started a run (null for runs started by a request).
ALTER TABLE public.embedded_runs ADD COLUMN IF NOT EXISTS schedule_id uuid NULL REFERENCES public.agent_run_schedules(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_embedded_runs_schedule ON public.embedded_runs(schedule_id, created_at DESC) WHERE schedule_id IS NOT NULL;
