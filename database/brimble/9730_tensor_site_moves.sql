-- Published apps move from a Fly machine each to shared machines on Agent37
-- (lib/tensor-site-move.ts). While one moves, publishing it waits; what it left on Fly is kept a
-- week as a way back, then removed.
--
--   moving_since            when its move began; null when it is not being moved
--   moved_at                when it moved
--   moved_from_machine_id   the Fly machine it left, until that is removed
--   moved_from_volume_id    that machine's disk
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Only adds columns the
-- live build does not read.

alter table public.tensor_cloud_deployments
  add column if not exists moving_since timestamptz,
  add column if not exists moved_at timestamptz,
  add column if not exists moved_from_machine_id text,
  add column if not exists moved_from_volume_id text;
