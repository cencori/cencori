-- Per-tool approval rules on an agent (the same shape installations use:
-- lib/embedded/approval-policy.ts), for sessions started with agent_id.
ALTER TABLE public.agent_configs ADD COLUMN IF NOT EXISTS approval_policy jsonb;
