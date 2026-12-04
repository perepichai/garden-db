-- ai_log (CLAUDE.md Stage 3): what was asked and how it was answered. Service role only, through ask_log_add.
-- No IP, no user id, no names: name_flag is a boolean (a generic pattern matched the output), contact details are
-- removed from the question by the function before it gets here.

create table public.ai_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  question   text        not null check (length(question) <= 1000),
  source_ids bigint[]    not null default '{}',
  provider   text        not null check (provider in ('gemini', 'groq', 'none')),
  not_found  boolean     not null,
  name_flag  boolean     not null default false
);
comment on table public.ai_log is 'One row per question sent to the model (service role only). No IP and no personal data.';
create index ai_log_at_idx on public.ai_log (at);
alter table public.ai_log enable row level security;
revoke all on public.ai_log from public, anon, authenticated, service_role;
grant select, delete on public.ai_log to service_role; -- review and clean-up; writes go through the function

create function public.ask_log_add(p_question text, p_source_ids bigint[], p_provider text, p_not_found boolean, p_name_flag boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.ai_log (question, source_ids, provider, not_found, name_flag)
  values (left(p_question, 1000), coalesce(p_source_ids, '{}'), p_provider, p_not_found, coalesce(p_name_flag, false));
end $$;

revoke all on function public.ask_log_add(text, bigint[], text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.ask_log_add(text, bigint[], text, boolean, boolean) to service_role;
