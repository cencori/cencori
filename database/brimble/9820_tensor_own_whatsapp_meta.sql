-- Someone's own WhatsApp now connects through Cencori's own Meta app, not Kapso
-- (lib/tensor-own-whatsapp.ts). Meta hands the chats over once and keeps none for us, so they are
-- kept here: the words encrypted, for 180 days at most, and gone the moment it is disconnected.
alter table public.tensor_own_whatsapp alter column customer_id drop not null;
alter table public.tensor_own_whatsapp add column if not exists waba_id text;
alter table public.tensor_own_whatsapp add column if not exists token_encrypted text;
-- Cencori's permanent Meta token works for this number; the one kept above ends after 60 days.
alter table public.tensor_own_whatsapp add column if not exists permanent_token boolean not null default false;
-- Where Meta is with handing over the chats from before.
alter table public.tensor_own_whatsapp add column if not exists history text not null default 'none' check (history in ('none', 'asked', 'coming', 'done', 'declined', 'failed'));
alter table public.tensor_own_whatsapp add column if not exists history_progress integer not null default 0;
create index if not exists tensor_own_whatsapp_waba_idx on public.tensor_own_whatsapp (waba_id);

create table if not exists public.tensor_own_whatsapp_people (
  user_id uuid not null references public.tensor_own_whatsapp(user_id) on delete cascade,
  -- Their number, digits only; or WhatsApp's id for someone whose number it hides.
  person text not null,
  name text,
  -- The name is from the owner's own contacts, which wins over what people call themselves.
  saved boolean not null default false,
  last_in timestamptz,
  last_out timestamptz,
  primary key (user_id, person)
);
create index if not exists tensor_own_whatsapp_people_last_in_idx on public.tensor_own_whatsapp_people (user_id, last_in desc);
alter table public.tensor_own_whatsapp_people enable row level security;
revoke all on table public.tensor_own_whatsapp_people from anon, authenticated;
grant all on table public.tensor_own_whatsapp_people to service_role;

create table if not exists public.tensor_own_whatsapp_messages (
  user_id uuid not null references public.tensor_own_whatsapp(user_id) on delete cascade,
  message_id text not null,
  person text not null,
  mine boolean not null,
  at timestamptz not null,
  body_encrypted text not null,
  primary key (user_id, message_id)
);
create index if not exists tensor_own_whatsapp_messages_chat_idx on public.tensor_own_whatsapp_messages (user_id, person, at desc);
create index if not exists tensor_own_whatsapp_messages_at_idx on public.tensor_own_whatsapp_messages (at);
alter table public.tensor_own_whatsapp_messages enable row level security;
revoke all on table public.tensor_own_whatsapp_messages from anon, authenticated;
grant all on table public.tensor_own_whatsapp_messages to service_role;

-- Keeps messages and names in one go. Meta sends things twice and out of order: neither matters.
create or replace function public.tensor_own_whatsapp_keep(p_user_id uuid, p_messages jsonb, p_people jsonb)
returns void language plpgsql set search_path = public as $$
begin
  insert into tensor_own_whatsapp_messages (user_id, message_id, person, mine, at, body_encrypted)
  select p_user_id, m.id, m.person, m.mine, m.at, m.body
  from jsonb_to_recordset(p_messages) as m(id text, person text, mine boolean, at timestamptz, body text)
  on conflict (user_id, message_id) do update set body_encrypted = excluded.body_encrypted;

  insert into tensor_own_whatsapp_people as had (user_id, person, last_in, last_out)
  select p_user_id, m.person, max(m.at) filter (where not m.mine), max(m.at) filter (where m.mine)
  from jsonb_to_recordset(p_messages) as m(person text, mine boolean, at timestamptz)
  group by m.person
  on conflict (user_id, person) do update
  set last_in = greatest(had.last_in, excluded.last_in), last_out = greatest(had.last_out, excluded.last_out);

  insert into tensor_own_whatsapp_people as had (user_id, person, name, saved)
  select p_user_id, p.person, p.name, p.saved
  from jsonb_to_recordset(p_people) as p(person text, name text, saved boolean)
  on conflict (user_id, person) do update
  set name = excluded.name, saved = had.saved or excluded.saved
  where excluded.saved or not had.saved;
end $$;

-- Takes out messages that were deleted or never arrived, and says whose chats they were in.
create or replace function public.tensor_own_whatsapp_drop(p_user_id uuid, p_ids text[])
returns table (person text) language plpgsql set search_path = public as $$
#variable_conflict use_column
declare
  touched text[];
begin
  with gone as (
    delete from tensor_own_whatsapp_messages where user_id = p_user_id and message_id = any(p_ids) returning person
  )
  select array_agg(distinct gone.person) into touched from gone;
  update tensor_own_whatsapp_people as had
  set last_in = (select max(at) from tensor_own_whatsapp_messages m where m.user_id = p_user_id and m.person = had.person and not m.mine),
      last_out = (select max(at) from tensor_own_whatsapp_messages m where m.user_id = p_user_id and m.person = had.person and m.mine)
  where had.user_id = p_user_id and had.person = any(touched);
  return query select unnest(touched);
end $$;

revoke all on function public.tensor_own_whatsapp_keep(uuid, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.tensor_own_whatsapp_drop(uuid, text[]) from public, anon, authenticated;
grant execute on function public.tensor_own_whatsapp_keep(uuid, jsonb, jsonb) to service_role;
grant execute on function public.tensor_own_whatsapp_drop(uuid, text[]) to service_role;

notify pgrst, 'reload schema';
