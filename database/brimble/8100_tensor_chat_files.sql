-- Files they send a bot with a message (lib/tensor-chat-files.ts): a PDF, a Word document, notes.
-- Each kept in storage; here its name, address, type, size and the words read from it, so the
-- bot reads what is in it in later turns too. Null for a message without files.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_chat_messages add column if not exists files jsonb;
