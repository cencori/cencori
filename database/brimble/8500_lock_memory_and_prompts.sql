-- Memories, cached prompts, the prompt registry and verification codes are
-- server-only: the app uses them as service_role, after its own access checks.
-- The browser roles need no grants on them.
--
-- brimble:every-deploy
-- Re-applied on every deploy so a schema restore can't bring the grants back.
-- Only REVOKE: dropping the policies needs an exclusive lock on busy tables,
-- and without a grant a policy gives nothing. Revokes only what is there.

do $$
declare
    t text;
begin
    foreach t in array array[
        'gateway_memories', 'project_memory_settings',
        'memory_entities', 'memory_entity_edges', 'memory_entity_mentions',
        'prompt_cache_entries', 'prompt_cache_events', 'prompt_cache_settings',
        'prompt_registry', 'prompt_versions',
        'verification_codes'
    ] loop
        if to_regclass('public.' || t) is null then
            continue;
        end if;
        if exists (
            select 1
            from pg_class c, aclexplode(c.relacl) g
            where c.oid = to_regclass('public.' || t)
              and g.grantee in (0, 'anon'::regrole, 'authenticated'::regrole)
        ) then
            execute format('revoke all on public.%I from public, anon, authenticated', t);
        end if;
    end loop;
end
$$;
