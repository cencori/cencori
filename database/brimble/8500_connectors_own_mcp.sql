-- Apps in the connector catalog that run their own MCP server (lib/tensor-remote-connectors.ts):
-- the row names the server, and a Tensor user signs in to it with the MCP authorization flow
-- (Cencori registers itself, PKCE). Its own tools are served beside the managed apps'.
--
-- `connectable` says a row can be connected at all: a managed app, or an app with its own server.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.connectors add column if not exists mcp_url text;
alter table public.connectors add column if not exists connectable boolean
  generated always as (composio_toolkit is not null or mcp_url is not null) stored;

create index if not exists connectors_connectable_idx on public.connectors (connectable, status, slug);

-- Metrifox: billing, usage metering and entitlements for software companies.
insert into public.connectors (slug, name, source, auth_type, mcp_transport, mcp_url, description, logo_url, categories, tools_count, status)
values (
  'metrifox',
  'Metrifox',
  'cencori',
  'oauth2',
  'streamable-http',
  'https://api.metrifox.com/mcp',
  'Billing and monetization for software: customers, subscriptions, plans, usage, entitlements, invoices and revenue.',
  'https://metrifox.com/metrifox-icon.png',
  array['payment processing', 'accounting'],
  35,
  'active'
)
on conflict (slug) do update set
  name = excluded.name,
  auth_type = excluded.auth_type,
  mcp_transport = excluded.mcp_transport,
  mcp_url = excluded.mcp_url,
  description = excluded.description,
  logo_url = excluded.logo_url,
  categories = excluded.categories,
  tools_count = excluded.tools_count,
  status = excluded.status;
