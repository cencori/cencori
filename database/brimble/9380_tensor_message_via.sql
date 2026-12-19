-- Where a message in a plain chat was said, when not in the app (lib/tensor-chats.ts): whatsapp for
-- theirs sent from WhatsApp and Tensor's answers and texts that went there. Null is the app.
alter table public.tensor_chat_messages add column if not exists via text;
