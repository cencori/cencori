-- The last overdue-plan email an organization got: '<when it lapsed>|<stage>', so each stage is
-- sent once per lapse. See lib/billing/plan-overdue-emails.ts.
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS plan_overdue_email text;
