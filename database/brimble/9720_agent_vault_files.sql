-- Files in a vault: a user's CV, cover letter or ID, which an agent attaches
-- to a form with the browser (browser_upload) without the model ever reading
-- them. Encrypted with the organization's key like secrets (lib/vault/files.ts),
-- kept here rather than in file storage, which serves files without a sign-in.
-- At most 5 MB a file and 10 files a vault (enforced in lib/vault/files.ts).

CREATE TABLE IF NOT EXISTS public.agent_vault_files (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    vault_id uuid NOT NULL REFERENCES public.agent_vaults(id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
    filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
    content_type text NOT NULL,
    size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
    content_encrypted text NOT NULL,
    -- NULL: any site the browser may open. Otherwise only these (and subdomains).
    allowed_hosts text[] NULL CHECK (allowed_hosts IS NULL OR cardinality(allowed_hosts) BETWEEN 1 AND 16),
    description text NULL CHECK (description IS NULL OR char_length(description) <= 500),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz NULL,
    UNIQUE (vault_id, name)
);

CREATE INDEX IF NOT EXISTS agent_vault_files_project ON public.agent_vault_files (project_id);

ALTER TABLE public.agent_vault_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_vault_files FROM anon, authenticated;
GRANT ALL ON TABLE public.agent_vault_files TO service_role;
