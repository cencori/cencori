-- The browser tool (lib/browser): agents browse on Browserbase.
--
-- agent_browser_profiles: one Browserbase context per end user per project
-- (or one shared, for conversations with no end user), so a site they signed in
-- to stays signed in next time.
-- agent_browser_sessions: the browser a conversation (a run or a session) has
-- open. Each tool call connects to it, acts and lets go; it's released when the
-- run ends or it sits idle, and charged by the minute (web.agent_browser) and proxy MB (web.proxy_data).
-- Idempotent.

CREATE TABLE IF NOT EXISTS public.agent_browser_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    external_user_id text NULL,
    browserbase_context_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_browser_profiles_project_user_key
    ON public.agent_browser_profiles (project_id, coalesce(external_user_id, ''));

CREATE TABLE IF NOT EXISTS public.agent_browser_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL,
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    agent_id uuid NULL,
    conversation_id text NOT NULL,
    surface text NULL,
    external_user_id text NULL,
    browserbase_session_id text NOT NULL,
    -- Encrypted with the organization's key: the URL carries Browserbase's signing key.
    connect_url_encrypted text NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'released')),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz NOT NULL DEFAULT now(),
    released_at timestamptz NULL,
    minutes integer NULL,
    proxy_bytes bigint NULL,
    charged_usd numeric(12,6) NULL
);
-- At most one open browser per conversation.
CREATE UNIQUE INDEX IF NOT EXISTS agent_browser_sessions_open_conversation
    ON public.agent_browser_sessions (project_id, conversation_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS agent_browser_sessions_open_idle
    ON public.agent_browser_sessions (last_used_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS agent_browser_sessions_project_time
    ON public.agent_browser_sessions (project_id, created_at DESC);

ALTER TABLE public.agent_browser_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_browser_sessions ADD COLUMN IF NOT EXISTS proxy_bytes bigint NULL;
ALTER TABLE public.agent_browser_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_browser_profiles FROM anon, authenticated;
REVOKE ALL ON TABLE public.agent_browser_sessions FROM anon, authenticated;
GRANT ALL ON TABLE public.agent_browser_profiles TO service_role;
GRANT ALL ON TABLE public.agent_browser_sessions TO service_role;
