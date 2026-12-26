-- What was said on Tensor's WhatsApp number, by WhatsApp's id for it (lib/tensor-whatsapp-replies.ts).
-- When someone replies to one message, WhatsApp gives only that message's id: this says which it was.
-- Only the start of each is kept, for 60 days, and it goes when their WhatsApp is unlinked.
create table if not exists public.tensor_whatsapp_messages (
  id text primary key,
  phone text not null references public.tensor_whatsapp_links(phone) on delete cascade,
  user_id uuid not null,
  text text not null,
  created_at timestamptz not null default now()
);
create index if not exists tensor_whatsapp_messages_phone_idx on public.tensor_whatsapp_messages (phone, created_at);
alter table public.tensor_whatsapp_messages enable row level security;
revoke all on table public.tensor_whatsapp_messages from anon, authenticated;
grant all on table public.tensor_whatsapp_messages to service_role;

notify pgrst, 'reload schema';
