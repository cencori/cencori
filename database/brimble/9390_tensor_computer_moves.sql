-- Moving computers made on Fly to Agent37 (lib/tensor-computer-move.ts): one move at a time per
-- computer, and the Fly machine and volume it came from kept a week before they are removed.
alter table public.tensor_cloud_tasks add column if not exists moving_since timestamptz;
alter table public.tensor_cloud_tasks add column if not exists moved_at timestamptz;
alter table public.tensor_cloud_tasks add column if not exists moved_from_machine_id text;
alter table public.tensor_cloud_tasks add column if not exists moved_from_volume_id text;
-- The computers still on Fly that could move: machine ids on Agent37 start with z37.
create index if not exists tensor_cloud_tasks_on_fly_idx on public.tensor_cloud_tasks (last_connected_at)
  where machine_id is not null and machine_id not like 'z37%' and status in ('ready', 'stopped');
-- Moved ones whose Fly machine is still kept.
create index if not exists tensor_cloud_tasks_moved_from_idx on public.tensor_cloud_tasks (moved_at)
  where moved_from_machine_id is not null;
