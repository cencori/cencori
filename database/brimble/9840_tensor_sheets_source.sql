-- The Excel file a spreadsheet was started from (lib/tensor-sheet-import.ts): { key, name } in the
-- tensor-files store. Its download is that same file with only the changed cells written in
-- (lib/tensor-sheet-download.ts), so their colours, borders and charts stay as they were.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

alter table public.tensor_sheets add column if not exists source jsonb;

comment on column public.tensor_sheets.source is 'The Excel file it was started from, { key, name } in tensor-files; null when Tensor made it.';
