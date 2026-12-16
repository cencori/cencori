-- Tensor's shared WhatsApp (8000_tensor_shared_whatsapp.sql, 9000_tensor_whatsapp_classic.sql) made
-- its tables without the grant every other table here has, so Cencori (PostgREST as service_role)
-- could neither read nor write them: the number always read as not live, and saving it failed.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts. Safe to run twice.

grant all on table public.tensor_shared_whatsapp to service_role;
grant all on table public.tensor_whatsapp_links to service_role;
grant all on table public.tensor_whatsapp_link_codes to service_role;

-- PostgREST reads the change now, not at its next restart.
notify pgrst, 'reload schema';
