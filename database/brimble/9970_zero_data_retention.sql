-- Zero data retention, per project (Enterprise). While on, the API keeps no prompts or replies for
-- the project: see lib/gateway/zero-retention.ts. Off for every project until someone turns it on.
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS zero_data_retention boolean NOT NULL DEFAULT false;
