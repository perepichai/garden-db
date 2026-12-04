-- AI answer quota of the Edge Function `ask` (CLAUDE.md «Agentic UI v1», Stage 3): a per-user and a global limit per UTC
-- day, checked and counted in ONE transaction BEFORE any LLM call. A reservation is never refunded.
--
-- Counters live in the existing `rate_limits` table (no new table, no direct grants):
--   bucket 'ask_user_day',   subject = HMAC of the client IP (never the address), window_start = 00:00 UTC
--   bucket 'ask_global_day', subject = '*',                                      window_start = 00:00 UTC
-- Old windows are removed by the housekeeping in gate_take (older than 2 days).
--
-- The limits are arguments, built by the function from supabase/functions/_shared/ai.config.ts.

-- Returns {status: 'ok'|'user_limit'|'global_limit', user_used, global_used, resets_at}. Only 'ok' counts anything:
-- a rejected request consumes nothing. When both limits are reached the status is 'global_limit'.
create function public.ask_quota_reserve(p_user text, p_user_day_limit integer, p_global_day_limit integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  u integer;
  g integer;
  s text;
begin
  if p_user is null or length(p_user) < 1 or length(p_user) > 80 or p_user = '*'
     or p_user_day_limit is null or p_user_day_limit < 0 or p_global_day_limit is null or p_global_day_limit < 0 then
    raise exception 'invalid quota arguments';
  end if;
  -- Two passes. First WITHOUT the lock: a limit that is already reached is refused at once (counters only grow within a
  -- day, nothing is refunded, so that answer cannot be undone), and a flood of refused requests does not queue on the
  -- lock or hold database connections. Then, only if there is room, the same check again under one lock for all
  -- reservations: parallel requests cannot overshoot either cap (each statement sees the rows committed by the previous
  -- holder), and the check + increment are one transaction.
  for pass in 1..2 loop
    if pass = 2 then
      perform pg_advisory_xact_lock(hashtext('ask_quota_reserve'));
    end if;
    select coalesce(sum(r.count), 0) into u from public.rate_limits r
     where r.bucket = 'ask_user_day' and r.subject = p_user and r.window_start = day_w;
    select coalesce(sum(r.count), 0) into g from public.rate_limits r
     where r.bucket = 'ask_global_day' and r.subject = '*' and r.window_start = day_w;
    s := case when g >= p_global_day_limit then 'global_limit' when u >= p_user_day_limit then 'user_limit' else 'ok' end;
    exit when s <> 'ok';
  end loop;
  if s = 'ok' then
    insert into public.rate_limits as r (bucket, subject, window_start, count) values ('ask_user_day', p_user, day_w, 1)
      on conflict (bucket, subject, window_start) do update set count = r.count + 1;
    insert into public.rate_limits as r (bucket, subject, window_start, count) values ('ask_global_day', '*', day_w, 1)
      on conflict (bucket, subject, window_start) do update set count = r.count + 1;
    u := u + 1;
    g := g + 1;
  end if;
  return jsonb_build_object('status', s, 'user_used', u, 'global_used', g, 'resets_at', day_w + interval '24 hours');
end $$;

comment on function public.ask_quota_reserve(text, integer, integer) is
  'Atomic daily AI quota (per user + global, UTC day). Service role only: called by the Edge Function `ask` before any LLM call.';

revoke all on function public.ask_quota_reserve(text, integer, integer) from public, anon, authenticated;
grant execute on function public.ask_quota_reserve(text, integer, integer) to service_role;
