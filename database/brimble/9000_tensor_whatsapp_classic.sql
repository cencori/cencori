-- Tensor's shared WhatsApp number for accounts not on the bots layout (lib/tensor-shared-whatsapp.ts).
-- Their messages there go to a plain chat of theirs (chat_id), or to one of their projects (task_id)
-- once they write "@Project"; "@Tensor" goes back to the chat. Bots accounts keep using bot_id.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_whatsapp_links add column if not exists chat_id uuid;
alter table public.tensor_whatsapp_links add column if not exists task_id uuid;
alter table public.tensor_whatsapp_link_codes add column if not exists chat_id uuid;
alter table public.tensor_whatsapp_link_codes add column if not exists task_id uuid;
