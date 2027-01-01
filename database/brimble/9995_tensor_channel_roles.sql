-- Channels as bots (lib/tensor-chat-channels.ts): what each is there to do, in their words, and the
-- face they gave it. Both null until set: no role, and the face the apps draw from the chat's id.
alter table public.tensor_chats add column if not exists channel_role text;
alter table public.tensor_chats add column if not exists channel_avatar jsonb;

-- The lists on their other devices follow these too (9920).
drop trigger if exists tensor_live_channel on public.tensor_chats;
create trigger tensor_live_channel
  after insert or delete or update of channel_icon, channel_role, channel_avatar on public.tensor_chats
  for each row execute function public.tensor_live_channel();

notify pgrst, 'reload schema';
