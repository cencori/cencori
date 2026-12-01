-- Tensor reacting to comments on a project's published app (lib/tensor-quality-reactions.ts).
--
-- A comment that needs no work (a thanks, a joke, an "ok") gets a reaction instead of a turn.
-- Which one is kept on the comment: it is then handled, not waiting, and the project's recent
-- reactions are what Tensor varies from. An empty string is a comment that needed nothing.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts; the live build does not
-- read it before then.

alter table public.tensor_cloud_quality_comments
  add column if not exists reaction text;

comment on column public.tensor_cloud_quality_comments.reaction is
  'The emoji Tensor reacted with instead of taking the comment up in a turn; empty when it needed nothing.';
