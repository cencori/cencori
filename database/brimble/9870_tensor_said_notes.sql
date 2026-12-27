-- Voice notes they sent Tensor (lib/tensor-said-notes.ts): which message each is, how long, and the
-- shape of its sound. What was said is the message's own words; the audio is in private storage,
-- served only to its person (app/api/tensor/voice-notes), and arrives just after the message.
create table if not exists public.tensor_said_notes (
  -- Made on their device, so what they recorded can be played there before it is sent.
  id uuid primary key,
  user_id uuid not null,
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  message_id uuid not null unique references public.tensor_chat_messages(id) on delete cascade,
  seconds real not null,
  wave text not null,
  created_at timestamptz not null default now(),
  -- When its audio was kept; null until it is.
  stored_at timestamptz
);
create index if not exists tensor_said_notes_chat_idx on public.tensor_said_notes (chat_id);

alter table public.tensor_said_notes enable row level security;
revoke all on table public.tensor_said_notes from anon, authenticated;
grant all on table public.tensor_said_notes to service_role;

notify pgrst, 'reload schema';
