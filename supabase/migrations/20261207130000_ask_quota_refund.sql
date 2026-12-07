-- Refund of an `ask` quota unit (#36, owner decision 2026-12-07): when the final status of a question is
-- `ai_unavailable` (the provider failed, not the user), its user AND global unit is given back. Never for the limit
-- statuses (they count nothing), never twice, and never more than the request itself reserved.
--
-- How "once, and only what was reserved" holds: every successful reservation writes one row to ask_reservations and
-- returns its id to the Edge Function (the id never leaves the server). ask_quota_refund deletes THAT row and decrements
-- the counters of the window it was counted in only if it found it. A second refund of the same id, or an id that was
-- never issued, finds nothing and changes nothing; parallel requests each hold their own id, so N refunds can give back
-- at most N reservations. Daily refund caps per subject and in total (arguments, from ai.config.ts) keep the daily
-- limits a bound on provider calls (counters: rate_limits buckets ask_refund_user_day / ask_refund_global_day).
--
-- ask_quota_reserve keeps its signature and its reply; it only adds the key `reservation`, so the function deployed
-- before this migration keeps working (it ignores the key and never refunds; its rows are removed by the housekeeping).

create table public.ask_reservations (
  id           uuid        primary key default gen_random_uuid(),
  subject      text        not null,  -- the same HMAC of the client IP as rate_limits.subject; never an address
  window_start timestamptz not null,  -- the UTC day the unit was counted in
  created_at   timestamptz not null default now()
);
comment on table public.ask_reservations is
  'One row per counted `ask` question until it is refunded or expires (1 hour). Service role functions only.';
create index ask_reservations_created_idx on public.ask_reservations (created_at);
alter table public.ask_reservations enable row level security;
-- no direct access for anyone: only the two security definer functions below touch it
revoke all on public.ask_reservations from public, anon, authenticated, service_role;

create or replace function public.ask_quota_reserve(p_user text, p_user_day_limit integer, p_global_day_limit integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  u integer;
  g integer;
  s text;
  rid uuid;
begin
  if p_user is null or length(p_user) < 1 or length(p_user) > 80 or p_user = '*'
     or p_user_day_limit is null or p_user_day_limit < 0 or p_global_day_limit is null or p_global_day_limit < 0 then
    raise exception 'invalid quota arguments';
  end if;
  -- Two passes. First WITHOUT the lock: a limit that is already reached is refused at once, and a flood of refused
  -- requests does not queue on the lock or hold database connections. (A refund running at the same moment may free a
  -- unit just after such a refusal; the next question sees it.) Then, only if there is room, the same check again under
  -- one lock for all reservations and refunds: parallel requests cannot overshoot either cap, and the check + increment
  -- are one transaction.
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
    insert into public.ask_reservations (subject, window_start) values (p_user, day_w) returning id into rid;
    -- housekeeping: a request lives well under a minute, so an older reservation can no longer be refunded
    delete from public.ask_reservations where created_at < now() - interval '1 hour';
    u := u + 1;
    g := g + 1;
  end if;
  return jsonb_build_object('status', s, 'user_used', u, 'global_used', g, 'resets_at', day_w + interval '24 hours',
                            'reservation', rid);
end $$;

comment on function public.ask_quota_reserve(text, integer, integer) is
  'Atomic daily AI quota (per user + global, UTC day). Service role only: called by the Edge Function `ask` before any '
  'LLM call. Returns a reservation id for ask_quota_refund when status = ok.';

-- {refunded: false} when the id is unknown, already refunded or expired, or when the daily refund cap is reached (the
-- caps keep the 20 / 150 limits a real bound on provider calls: a question that fails again and again is not free
-- for ever). Otherwise {refunded: true} with TODAY's counters of the subject, in the shape of ask_quota_reserve
-- (status 'ok'). A reservation made before midnight decrements the window it was counted in (yesterday); the reply
-- still carries today's state, so the client never sees a stale day.
create function public.ask_quota_refund(p_reservation uuid, p_user_refund_limit integer, p_global_refund_limit integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  subj text;
  w timestamptz;
  ru integer;
  rg integer;
  u integer;
  g integer;
begin
  if p_reservation is null or p_user_refund_limit is null or p_user_refund_limit < 0
     or p_global_refund_limit is null or p_global_refund_limit < 0 then
    raise exception 'invalid refund arguments';
  end if;
  perform pg_advisory_xact_lock(hashtext('ask_quota_reserve')); -- the same lock as the reservation
  select r.subject, r.window_start into subj, w from public.ask_reservations r
   where r.id = p_reservation and r.created_at >= now() - interval '1 hour';
  if not found then
    return jsonb_build_object('refunded', false);
  end if;
  select coalesce(sum(r.count), 0) into ru from public.rate_limits r
   where r.bucket = 'ask_refund_user_day' and r.subject = subj and r.window_start = day_w;
  select coalesce(sum(r.count), 0) into rg from public.rate_limits r
   where r.bucket = 'ask_refund_global_day' and r.subject = '*' and r.window_start = day_w;
  if ru >= p_user_refund_limit or rg >= p_global_refund_limit then
    return jsonb_build_object('refunded', false); -- the unit stays counted; the row expires with the housekeeping
  end if;
  delete from public.ask_reservations where id = p_reservation;
  update public.rate_limits set count = greatest(count - 1, 0)
   where bucket = 'ask_user_day' and subject = subj and window_start = w;
  update public.rate_limits set count = greatest(count - 1, 0)
   where bucket = 'ask_global_day' and subject = '*' and window_start = w;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('ask_refund_user_day', subj, day_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('ask_refund_global_day', '*', day_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  select coalesce(sum(r.count), 0) into u from public.rate_limits r
   where r.bucket = 'ask_user_day' and r.subject = subj and r.window_start = day_w;
  select coalesce(sum(r.count), 0) into g from public.rate_limits r
   where r.bucket = 'ask_global_day' and r.subject = '*' and r.window_start = day_w;
  return jsonb_build_object('refunded', true, 'status', 'ok', 'user_used', u, 'global_used', g,
                            'resets_at', day_w + interval '24 hours');
end $$;

comment on function public.ask_quota_refund(uuid, integer, integer) is
  'Gives back the user + global unit of ONE ask reservation, at most once, within daily refund caps. Service role '
  'only: called by `ask` when the final status is ai_unavailable.';

revoke all on function public.ask_quota_reserve(text, integer, integer) from public, anon, authenticated;
grant execute on function public.ask_quota_reserve(text, integer, integer) to service_role;
revoke all on function public.ask_quota_refund(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.ask_quota_refund(uuid, integer, integer) to service_role;
