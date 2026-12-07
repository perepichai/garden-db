-- ai_log.attempts: one short reason code per FAILED provider attempt of a question, e.g. 'gemini:http:503',
-- 'gemini:rate:429', 'gemini:timeout', 'gemini:invalid' (unparseable model output). Codes only: no question text, no
-- response bodies, no provider messages. The check keeps it that way even if a caller passes something else.
--
-- ask_log_add gets p_attempts with a default, so the function deployed before this migration (five named arguments)
-- keeps writing rows until the new one is deployed. The old signature is dropped (an overload would make a
-- five-argument call ambiguous for PostgREST).

alter table public.ai_log
  add column attempts text[] not null default '{}'
  constraint ai_log_attempts_codes check (
    cardinality(attempts) <= 8
    and coalesce(array_ndims(attempts), 1) = 1
    and array_position(attempts, null) is null
    and (cardinality(attempts) = 0
         -- every element is exactly one code: splitting the joined string gives back the same number of elements
         or cardinality(string_to_array(array_to_string(attempts, ','), ',')) = cardinality(attempts)
         and array_to_string(attempts, ',') ~'^(gemini|groq):(rate|timeout|http|invalid)(:[0-9]{3})?(,(gemini|groq):(rate|timeout|http|invalid)(:[0-9]{3})?)*$')
  );
comment on column public.ai_log.attempts is 'Reason code per failed provider attempt (provider:reason[:http status]). Codes only.';
-- no new grant: the table stays service role only (select, delete); writes go through ask_log_add

drop function public.ask_log_add(text, bigint[], text, boolean, boolean);

create function public.ask_log_add(
  p_question text, p_source_ids bigint[], p_provider text, p_not_found boolean, p_name_flag boolean,
  p_attempts text[] default '{}'
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.ai_log (question, source_ids, provider, not_found, name_flag, attempts)
  values (left(p_question, 1000), coalesce(p_source_ids, '{}'), p_provider, p_not_found, coalesce(p_name_flag, false),
          coalesce(p_attempts, '{}'));
end $$;

revoke all on function public.ask_log_add(text, bigint[], text, boolean, boolean, text[]) from public, anon, authenticated;
grant execute on function public.ask_log_add(text, bigint[], text, boolean, boolean, text[]) to service_role;
