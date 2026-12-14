-- A run that waits (lib/embedded/run-pauses.ts): when the model calls a tool a
-- person must approve, or one of the caller's own tools, the run stops in
-- requires_action and its place is kept here until every call is answered.
-- One row per waiting run; it goes when the run carries on.
CREATE TABLE IF NOT EXISTS public.embedded_run_pauses (
    run_id uuid PRIMARY KEY REFERENCES public.embedded_runs(id) ON DELETE CASCADE,
    project_id uuid NOT NULL,
    state jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_embedded_run_pauses_expires ON public.embedded_run_pauses(expires_at);
ALTER TABLE public.embedded_run_pauses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.embedded_run_pauses FROM anon, authenticated;
GRANT ALL ON TABLE public.embedded_run_pauses TO service_role;

-- The caller's own tools a scheduled run offers its model (same shape as a run request's tools).
ALTER TABLE public.agent_run_schedules ADD COLUMN IF NOT EXISTS tools jsonb NULL;
