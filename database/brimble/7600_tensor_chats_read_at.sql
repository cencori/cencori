-- When the person last read a conversation (lib/tensor-chat-reads.ts): what a bot said after it is
-- unread, shown as such in the list of their bots (bold, with a count), as a messaging app does.
-- Null until it is first opened after this: nothing counts as unread before then.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_chats add column if not exists read_at timestamptz;
