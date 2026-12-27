-- Voice notes from Tensor (lib/tensor-voice-notes.ts): what it said, how long it is, the shape of
-- its sound, and whether it was played. The words are the message itself; the audio is in private
-- storage, served only to its person (app/api/tensor/voice-notes).
create table if not exists public.tensor_voice_notes (
  id uuid primary key,
  user_id uuid not null,
  chat_id uuid not null references public.tensor_chats(id) on delete cascade,
  -- The message it went out as; null until it is sent (one they beat Tensor to never is).
  message_id uuid references public.tensor_chat_messages(id) on delete cascade,
  words text not null,
  seconds real not null,
  -- Tensor sent it on its own, rather than when asked or spoken to: what the limits count.
  unprompted boolean not null default false,
  created_at timestamptz not null default now(),
  played_at timestamptz
);
create index if not exists tensor_voice_notes_user_idx on public.tensor_voice_notes (user_id, created_at desc);

alter table public.tensor_voice_notes enable row level security;
revoke all on table public.tensor_voice_notes from anon, authenticated;
grant all on table public.tensor_voice_notes to service_role;

-- People who asked not to be sent any. A table rather than a column: altering a busy table waits
-- behind the database's backups.
create table if not exists public.tensor_voice_notes_off (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);
alter table public.tensor_voice_notes_off enable row level security;
revoke all on table public.tensor_voice_notes_off from anon, authenticated;
grant all on table public.tensor_voice_notes_off to service_role;

notify pgrst, 'reload schema';
