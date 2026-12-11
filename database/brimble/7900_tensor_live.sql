-- Real time across a person's devices (lib/tensor-live.ts): every change to their conversations is
-- announced on the `tensor_live` channel, and Cencori passes it to each of their open devices (the
-- web, the phone, the desktop), which read the conversation again. Only ids go out, never content.
--
-- One trigger on the table catches every way a message is written: sent from any device, a bot's
-- answer, a job or a scheduled task reporting back, a group, a message deleted.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

create or replace function public.tensor_live_message() returns trigger
language plpgsql as $$
declare
  row_ record := coalesce(new, old);
begin
  perform pg_notify(
    'tensor_live',
    json_build_object('user', row_.user_id, 'chat', row_.chat_id, 'kind', 'message', 'op', lower(tg_op))::text
  );
  return null;
end;
$$;

drop trigger if exists tensor_live_message on public.tensor_chat_messages;
create trigger tensor_live_message
  after insert or delete or update of status, content on public.tensor_chat_messages
  for each row execute function public.tensor_live_message();

-- Read on one device, read on all: the unread counts follow.
create or replace function public.tensor_live_chat() returns trigger
language plpgsql as $$
begin
  perform pg_notify(
    'tensor_live',
    json_build_object('user', new.user_id, 'chat', new.id, 'kind', 'chat', 'op', 'update')::text
  );
  return null;
end;
$$;

drop trigger if exists tensor_live_chat on public.tensor_chats;
create trigger tensor_live_chat
  after update of read_at, title on public.tensor_chats
  for each row execute function public.tensor_live_chat();
