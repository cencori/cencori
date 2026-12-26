-- Someone's own WhatsApp Business number, which Tensor reads and answers for them
-- (lib/tensor-own-whatsapp.ts). The conversations stay where the number is connected (Kapso) and are
-- read when they are needed: no message is kept here, only the ids of those already looked at.
create table if not exists public.tensor_own_whatsapp (
  user_id uuid primary key,
  customer_id text not null,
  -- Null until they have signed in with Meta and the number is found.
  phone_number_id text unique,
  phone text,
  connected_at timestamptz,
  -- How they want to hear of new messages, and which, in their own words.
  watch text not null default 'important' check (watch in ('every', 'important', 'off')),
  wish text,
  created_at timestamptz not null default now()
);
alter table public.tensor_own_whatsapp enable row level security;
revoke all on table public.tensor_own_whatsapp from anon, authenticated;
grant all on table public.tensor_own_whatsapp to service_role;

create table if not exists public.tensor_own_whatsapp_seen (
  user_id uuid not null references public.tensor_own_whatsapp(user_id) on delete cascade,
  message_id text not null,
  sender text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (user_id, message_id)
);
create index if not exists tensor_own_whatsapp_seen_sender_idx on public.tensor_own_whatsapp_seen (user_id, sender, created_at desc);
create index if not exists tensor_own_whatsapp_seen_created_idx on public.tensor_own_whatsapp_seen (created_at);
alter table public.tensor_own_whatsapp_seen enable row level security;
revoke all on table public.tensor_own_whatsapp_seen from anon, authenticated;
grant all on table public.tensor_own_whatsapp_seen to service_role;

notify pgrst, 'reload schema';
