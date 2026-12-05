-- The chat in a Tensor project where its business was set up (lib/tensor-business.ts): where Tensor
-- tells the owner, in its own words, what needs them (a customer asking for a person, a transfer to
-- confirm, a double booking), as it happens.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_project_businesses
  add column if not exists home_chat_id uuid references public.tensor_cloud_chats(id) on delete set null;
