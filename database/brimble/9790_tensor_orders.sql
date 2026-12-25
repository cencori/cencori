-- Orders placed through a connected shop (Chowdeck), followed until they are delivered
-- (lib/tensor-orders.ts): the order card in the chat reads its row, and Tensor texts them when it
-- sets off, when the rider is there, or when it is cancelled.
create table if not exists public.tensor_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  connection_id uuid not null,
  -- The shop's own id for the order.
  order_id text not null,
  app text not null,
  place text,
  state text not null default 'received' check (state in ('received', 'preparing', 'on_way', 'arrived', 'delivered', 'cancelled')),
  -- When it reached this state, as far as we saw.
  since timestamptz not null default now(),
  -- What the rider asks for at the door; wiped once the order is over.
  pin text,
  -- Streets around the shop and their address, as drawn paths. Never where either is.
  map jsonb,
  failures int not null default 0,
  checked_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  -- Delivered, cancelled, or no longer followed.
  ended_at timestamptz,
  unique (user_id, connection_id, order_id)
);
create index if not exists tensor_orders_open_idx on public.tensor_orders (checked_at) where ended_at is null;
alter table public.tensor_orders enable row level security;
revoke all on table public.tensor_orders from anon, authenticated;
grant all on table public.tensor_orders to service_role;

notify pgrst, 'reload schema';
