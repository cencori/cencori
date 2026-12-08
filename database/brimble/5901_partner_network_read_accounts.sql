-- auth_users has row-level security on and no policies, so only its owner
-- (Cencori's Better Auth) sees rows. The Partner Network portal reads an
-- account's id, name and email (5900_partner_network.sql grants those
-- columns) to show who applied and who reviewed; this lets it see the rows.
do $$
begin
    if not exists (
        select 1 from pg_policies
        where schemaname = 'public' and tablename = 'auth_users'
          and policyname = 'partners_portal_read'
    ) then
        create policy partners_portal_read on public.auth_users
            for select to partners_portal using (true);
    end if;
end
$$;
