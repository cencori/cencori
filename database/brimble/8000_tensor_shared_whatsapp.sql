-- Tensor's own WhatsApp number, shared by everyone (lib/tensor-shared-whatsapp.ts): anyone links
-- their WhatsApp with one tap (a message with a code typed in), then texts their bots there. Each
-- message goes to the bot they last talked to (Tensor first), "@Name" changes it, and the answer
-- comes back on WhatsApp and shows in the bot's conversation in the apps.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

-- The number: one row. Pending while Meta's code is waited for, live once it is registered.
create table if not exists public.tensor_shared_whatsapp (
  id smallint primary key default 1 check (id = 1),
  phone text not null,
  phone_number_id text not null,
  status text not null default 'pending' check (status in ('pending', 'live')),
  pin_encrypted text,
  code_sent_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Who each WhatsApp number is: one person, and the bot their messages go to now.
create table if not exists public.tensor_whatsapp_links (
  phone text primary key,
  user_id uuid not null,
  bot_id uuid,
  linked_at timestamptz not null default now(),
  last_message_at timestamptz
);
create index if not exists tensor_whatsapp_links_user_idx on public.tensor_whatsapp_links (user_id);

-- A link's code, typed into the message that links them: one use, for a short while.
create table if not exists public.tensor_whatsapp_link_codes (
  code text primary key,
  user_id uuid not null,
  bot_id uuid,
  expires_at timestamptz not null
);
create index if not exists tensor_whatsapp_link_codes_user_idx on public.tensor_whatsapp_link_codes (user_id);

alter table public.tensor_shared_whatsapp enable row level security;
alter table public.tensor_whatsapp_links enable row level security;
alter table public.tensor_whatsapp_link_codes enable row level security;
