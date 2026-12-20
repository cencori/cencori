-- Vaults (lib/vault): passwords, tokens and other secrets an agent uses on
-- someone's behalf without ever seeing them. The model only sees a placeholder
-- ({{vault.name}}); Cencori puts the real value in at the last moment (typed
-- into a page by the browser tool), only on a host the secret allows.
--
-- A project has one shared vault (external_user_id NULL, the owner's own
-- secrets) and one vault per end user (their own logins). A run or session for
-- an end user can use that user's vault and the shared one, never another
-- user's. Values are encrypted with the organization's key and never returned.
-- Idempotent.

CREATE TABLE IF NOT EXISTS public.agent_vaults (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    external_user_id text NULL CHECK (external_user_id IS NULL OR length(external_user_id) BETWEEN 1 AND 256),
    name text NULL CHECK (name IS NULL OR length(name) <= 128),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- One shared vault and one per end user, per project.
CREATE UNIQUE INDEX IF NOT EXISTS agent_vaults_project_user_key
    ON public.agent_vaults (project_id, coalesce(external_user_id, ''));

CREATE TABLE IF NOT EXISTS public.agent_vault_secrets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id uuid NOT NULL REFERENCES public.agent_vaults(id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
    value_encrypted text NOT NULL,
    -- Hostnames the value may be used on (a host or any subdomain of it).
    allowed_hosts text[] NOT NULL CHECK (cardinality(allowed_hosts) BETWEEN 1 AND 16),
    description text NULL CHECK (description IS NULL OR length(description) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz NULL,
    UNIQUE (vault_id, name)
);
CREATE INDEX IF NOT EXISTS agent_vault_secrets_project ON public.agent_vault_secrets (project_id);

-- Every use of a secret: which agent, where it went, when. Never the value.
CREATE TABLE IF NOT EXISTS public.agent_vault_secret_uses (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    vault_id uuid NULL REFERENCES public.agent_vaults(id) ON DELETE SET NULL,
    secret_id uuid NULL REFERENCES public.agent_vault_secrets(id) ON DELETE SET NULL,
    secret_name text NOT NULL,
    external_user_id text NULL,
    agent_id uuid NULL,
    conversation_id text NULL,
    surface text NULL,
    tool text NOT NULL,
    host text NOT NULL,
    allowed boolean NOT NULL,
    used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_vault_secret_uses_project_time ON public.agent_vault_secret_uses (project_id, used_at DESC);
CREATE INDEX IF NOT EXISTS agent_vault_secret_uses_secret_time ON public.agent_vault_secret_uses (secret_id, used_at DESC);

ALTER TABLE public.agent_vaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_vault_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_vault_secret_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_vaults FROM anon, authenticated;
REVOKE ALL ON TABLE public.agent_vault_secrets FROM anon, authenticated;
REVOKE ALL ON TABLE public.agent_vault_secret_uses FROM anon, authenticated;
GRANT ALL ON TABLE public.agent_vaults TO service_role;
GRANT ALL ON TABLE public.agent_vault_secrets TO service_role;
GRANT ALL ON TABLE public.agent_vault_secret_uses TO service_role;
