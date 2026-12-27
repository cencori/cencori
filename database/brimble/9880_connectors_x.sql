-- X (Twitter) in the connector catalog, through Cencori's own X developer app (lib/tensor-x.ts,
-- decided 2026-12-27): mcp_url is X's API, which that file calls itself; it is not an MCP server.
-- The catalog's own X app was suspended by X in February 2026.
--
-- It is offered only once TENSOR_X_CLIENT_ID and TENSOR_X_CLIENT_SECRET are set.
insert into public.connectors (slug, name, source, auth_type, mcp_url, description, logo_url, categories, tools_count, status, asks_first_tools)
values (
  'twitter',
  'X',
  'cencori',
  'oauth2',
  'https://api.x.com/2',
  'Post, reply and write threads, search X, read your timeline and mentions, and see how your posts are doing.',
  'https://abs.twimg.com/responsive-web/client-web/icon-default.522d363a.png',
  array['social media accounts', 'marketing'],
  30,
  'active',
  array['create_post', 'create_thread', 'delete_post', 'repost', 'hide_reply']
)
on conflict (slug) do update set
  name = excluded.name,
  source = excluded.source,
  auth_type = excluded.auth_type,
  mcp_url = excluded.mcp_url,
  description = excluded.description,
  logo_url = coalesce(connectors.logo_url, excluded.logo_url),
  categories = excluded.categories,
  tools_count = excluded.tools_count,
  status = excluded.status,
  asks_first_tools = excluded.asks_first_tools;
