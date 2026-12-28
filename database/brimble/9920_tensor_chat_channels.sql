-- Channels (lib/tensor-chat-channels.ts): named conversations with Tensor for one topic each, beside
-- their main chat. A channel is a chat with an icon; its title is its name. Null: not a channel.
alter table public.tensor_chats add column if not exists channel_icon text;
create index if not exists tensor_chats_channels_idx on public.tensor_chats (user_id, updated_at desc) where channel_icon is not null;

-- Made, changed or deleted on one device, or by Tensor: the lists on the others follow.
create or replace function public.tensor_live_channel() returns trigger
language plpgsql as $$
declare
  one public.tensor_chats := coalesce(new, old);
begin
  if one.channel_icon is not null then
    perform pg_notify(
      'tensor_live',
      json_build_object('user', one.user_id, 'chat', one.id, 'kind', 'chat', 'op', lower(tg_op))::text
    );
  end if;
  return null;
end;
$$;

drop trigger if exists tensor_live_channel on public.tensor_chats;
create trigger tensor_live_channel
  after insert or delete or update of channel_icon on public.tensor_chats
  for each row execute function public.tensor_live_channel();

notify pgrst, 'reload schema';
