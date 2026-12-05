-- Pictures Tensor makes for what it builds (lib/tensor-images.ts): a flyer, a banner, a product
-- shot. Made in the background during a turn, billed like the turn, stored with Cencori's files,
-- and fetched into the project by Tensor. One row per picture, for Tensor to check back on.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

create table if not exists public.tensor_images (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tensor_cloud_tasks(id) on delete cascade,
  user_id uuid not null,
  prompt text not null,
  shape text not null default 'square' check (shape in ('square', 'portrait', 'landscape')),
  status text not null default 'making' check (status in ('making', 'ready', 'failed')),
  url text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists tensor_images_task_idx on public.tensor_images (task_id, created_at desc);

alter table public.tensor_images enable row level security;
revoke all on table public.tensor_images from anon, authenticated;
grant all on table public.tensor_images to service_role;
