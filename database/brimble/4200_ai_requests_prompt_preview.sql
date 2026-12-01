-- The request logs table previews each request by what the user asked, not by the system prompt.
-- The first message is almost always the system prompt ("You are Tensor, ..."), so every row of an
-- app read the same. This returns the text of the last user message instead, as the detail panel
-- does (extractRequestPrompt in components/audit/RequestDetailModal.tsx).
--
-- It is a PostgREST computed field: `select=...,prompt_preview` runs it on the page of rows being
-- returned, so the list never ships the full request_payload (tens of KB a row).
--
-- Order of preference: the last message with role "user" (string content, or the text parts of
-- an array), then a Responses-API string `input`, then the first message as before. Cut to 200
-- characters; the table truncates further.

create or replace function public.prompt_preview(r public.ai_requests)
returns text
language sql
stable
as $$
    select left(coalesce(
        (
            select case jsonb_typeof(m->'content')
                when 'string' then m->>'content'
                when 'array' then (
                    select string_agg(part->>'text', ' ')
                    from jsonb_array_elements(m->'content') as part
                    where jsonb_typeof(part) = 'object' and part->>'text' is not null
                )
            end
            from jsonb_array_elements(
                case when jsonb_typeof(r.request_payload->'messages') = 'array'
                    then r.request_payload->'messages' else '[]'::jsonb end
            ) with ordinality as t(m, i)
            where jsonb_typeof(m) = 'object' and m->>'role' = 'user'
            order by i desc
            limit 1
        ),
        case when jsonb_typeof(r.request_payload->'input') = 'string' then r.request_payload->>'input' end,
        case when jsonb_typeof(r.request_payload->'messages'->0->'content') = 'string'
            then r.request_payload->'messages'->0->>'content' end,
        ''
    ), 200)
$$;

revoke all on function public.prompt_preview(public.ai_requests) from public;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on function public.prompt_preview(public.ai_requests) from anon, authenticated;
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
        grant execute on function public.prompt_preview(public.ai_requests) to service_role;
    end if;
end $$;
