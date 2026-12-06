-- The connector catalog grows from a hand-curated handful to the full managed catalog
-- (lib/connectors/catalog-sync.ts): every app whose sign-in and tools Cencori runs for the
-- customer, behind it Composio's toolkits. Curated rows keep their own OAuth path and gain managed
-- sign-in where the app has it; the rest are rows of their own (source 'composio').
--
-- The composio_* columns are internal: GET /v1/connectors never returns them.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.connectors add column if not exists source text not null default 'cencori';
alter table public.connectors add column if not exists description text;
alter table public.connectors add column if not exists logo_url text;
alter table public.connectors add column if not exists categories text[] not null default '{}';
alter table public.connectors add column if not exists tools_count integer;
-- The app behind managed sign-in, how it signs in ('managed', 'key' or 'none'), and the
-- credential kind a 'key' app asks for.
alter table public.connectors add column if not exists composio_toolkit text;
alter table public.connectors add column if not exists composio_auth text;
alter table public.connectors add column if not exists composio_scheme text;
alter table public.connectors add column if not exists synced_at timestamptz;

create index if not exists connectors_source_idx on public.connectors (source);
create index if not exists connectors_categories_idx on public.connectors using gin (categories);
create index if not exists connectors_status_slug_idx on public.connectors (status, slug);
