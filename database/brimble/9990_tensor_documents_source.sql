-- The Word file a document was started from (lib/tensor-document-word.ts): { key, name, look } in the
-- tensor-files store. Its Word download is that same file with only the changed words written in, so
-- their letterhead, fonts, pictures and footnotes stay as they were.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_documents add column if not exists source jsonb;

comment on column public.tensor_documents.source is 'The Word file it was started from, { key, name, look } in tensor-files; null when Tensor wrote it.';
