-- Chowdeck: food delivery (Nigeria and Ghana), through its own MCP server (decided 2026-12-15).
-- A person signs in with their own Chowdeck account; a bot finds restaurants, builds a cart and,
-- once they say yes, places and pays for the order.
--
-- asks_first_tools: actions of an app that never run straight away. In a conversation they hand
-- back a confirmation that holds only once the person has written again (their yes); anywhere
-- else they are refused (lib/tensor-connectors.ts). For Chowdeck: paying for an order, claiming
-- a voucher (it uses up the offer) and saving an address to their account, which Chowdeck asks
-- clients to confirm with the customer first.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.connectors add column if not exists asks_first_tools text[] not null default '{}';

insert into public.connectors (slug, name, source, auth_type, mcp_transport, mcp_url, description, logo_url, categories, tools_count, status, asks_first_tools)
values (
  'chowdeck',
  'Chowdeck',
  'cencori',
  'oauth2',
  'streamable-http',
  'https://api.chowdeck.com/mcp',
  'Food delivery: find restaurants near you, read menus, build a cart, use vouchers, order and pay with your Chowdeck wallet or card, and track the delivery.',
  'https://chowdeck.com/favicon.ico',
  array['food delivery', 'shopping'],
  18,
  'active',
  array['confirm_checkout', 'claim_voucher', 'save_address']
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
  status = excluded.status,
  asks_first_tools = excluded.asks_first_tools;
