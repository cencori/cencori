-- Tensor 2.0, one chat (lib/tensor-one-chat.ts): the conversation each account lands in, and the
-- name they gave Tensor (null is "Tensor").
alter table public.user_profiles add column if not exists tensor_name text;
alter table public.user_profiles add column if not exists home_chat_id uuid references public.tensor_chats(id) on delete set null;

notify pgrst, 'reload schema';
