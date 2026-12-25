-- How Tensor has learned to be with each person (lib/tensor-one-chat.ts): its own notes on how
-- they like to be talked to, kept by Tensor as it gets to know them. Null until it has some.
alter table public.user_profiles add column if not exists tensor_manner text;

notify pgrst, 'reload schema';
