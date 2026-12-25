-- The model Tensor answers someone with, on the web, their phone and WhatsApp alike
-- (lib/tensor-models.ts has the list, and which plans may choose). Null is Maximo.
alter table public.user_profiles add column if not exists tensor_model text;

notify pgrst, 'reload schema';
