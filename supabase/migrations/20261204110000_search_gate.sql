-- Search gate (Edge Function `search`): server-side rate limiting, query-embedding cache and embedding budget.
--
-- Everything here is reachable ONLY by the service role (the Edge Function). Tables have RLS enabled, no policies and
-- no grants at all; the functions are SECURITY DEFINER (search_path = '') and executable by service_role only, so the
-- service role needs no direct table access. This is the first migration written under the closed default privileges
-- of 20261204100000: every grant below is explicit.
--
-- No raw IPs and no raw query text are ever stored: `subject` is an HMAC of the client IP (computed by the function with
-- a secret that lives only in Supabase secrets); the cache key is an HMAC of the normalized query text.

-- ------------------------------------------------------------------ tables
create table public.rate_limits (
  bucket       text        not null,
  subject      text        not null,                -- HMAC(ip), or '*' for global counters
  window_start timestamptz not null,
  count        integer     not null default 0 check (count >= 0),
  primary key (bucket, subject, window_start)
);
comment on table public.rate_limits is
  'Fixed-window counters (service role only, via gate_* functions). subject = HMAC of the client IP or ''*''. '
  'The row (bucket=embed_breaker, subject=*) is a circuit breaker: window_start = trip time, count = cool-down seconds.';
create index rate_limits_window_idx on public.rate_limits (window_start);
alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from public, anon, authenticated, service_role;

create table public.query_embedding_cache (
  query_hash   text primary key check (query_hash ~ '^[0-9a-f]{64}$'),  -- HMAC-SHA256 hex of the normalized query
  embedding    extensions.vector(768) not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_used_at timestamptz not null default now(),
  hits         integer     not null default 0
);
comment on table public.query_embedding_cache is
  'Query vectors keyed by a keyed hash of the normalized query (no query text). TTL + row cap enforced by gate_embedding_store.';
create index query_embedding_cache_expires_idx on public.query_embedding_cache (expires_at);
create index query_embedding_cache_used_idx on public.query_embedding_cache (last_used_at);
alter table public.query_embedding_cache enable row level security;
revoke all on public.query_embedding_cache from public, anon, authenticated, service_role;

-- ------------------------------------------------------------------ plain request limiter
-- One fixed window per (bucket, subject). Returns true when the request is allowed (and counted).
create function public.gate_take(p_bucket text, p_subject text, p_window_seconds integer, p_limit integer)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  w timestamptz;
  n integer;
begin
  if p_window_seconds < 1 or p_limit < 1 or length(p_bucket) > 40 or length(p_subject) > 80 then return false; end if;
  w := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits as r (bucket, subject, window_start, count) values (p_bucket, p_subject, w, 1)
  on conflict (bucket, subject, window_start) do update set count = r.count + 1 where r.count < p_limit
  returning r.count into n;
  if random() < 0.01 then  -- cheap housekeeping: drop windows older than 2 days (the breaker row is kept by its bucket)
    delete from public.rate_limits where window_start < now() - interval '2 days' and bucket <> 'embed_breaker';
  end if;
  return n is not null;
end $$;

-- ------------------------------------------------------------------ embedding cache
-- Returns the cached vector as text '[...]' or null (expired / absent); counts a hit.
create function public.gate_embedding_get(p_hash text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare v text;
begin
  update public.query_embedding_cache c set hits = c.hits + 1, last_used_at = now()
   where c.query_hash = p_hash and c.expires_at > now()
  returning c.embedding::text into v;
  return v;
end $$;

-- Stores a vector (validated: 768 numbers) with a TTL, then enforces the row cap by evicting expired and least recently used rows.
create function public.gate_embedding_store(p_hash text, p_embedding jsonb, p_ttl_seconds integer, p_max_rows integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_ttl_seconds < 60 or p_max_rows < 100 then raise exception 'invalid cache settings'; end if;
  insert into public.query_embedding_cache (query_hash, embedding, expires_at)
  values (p_hash, private.to_vector(p_embedding), now() + make_interval(secs => p_ttl_seconds))
  on conflict (query_hash) do update set embedding = excluded.embedding, expires_at = excluded.expires_at, last_used_at = now();
  delete from public.query_embedding_cache where expires_at <= now();
  delete from public.query_embedding_cache
   where query_hash in (select query_hash from public.query_embedding_cache order by last_used_at desc offset p_max_rows);
end $$;

-- ------------------------------------------------------------------ embedding budget (atomic)
-- Reserves ONE new query embedding for `search`. All checks and increments happen under one advisory lock, so
-- parallel requests cannot overshoot a cap. Status: ok | breaker | user_cap | minute_cap | budget.
--   p_user_day_limit    new embeddings one user may cause per UTC day
--   p_minute_limit      global new search embeddings per minute (kept below the provider's RPM)
--   p_search_day_limit  global new search embeddings per UTC day (= daily total minus the share reserved for «Запитати AI»)
--   p_total_day_limit   daily total across search AND ask (bucket embed_ask_day is written by the future `ask` function)
create function public.gate_embedding_reserve(
  p_user text, p_user_day_limit integer, p_minute_limit integer, p_search_day_limit integer, p_total_day_limit integer)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  min_w timestamptz := date_trunc('minute', now());
  u integer; m integer; s integer; a integer;
begin
  if length(p_user) > 80 then return 'user_cap'; end if;
  perform pg_advisory_xact_lock(hashtext('gate_embedding_reserve'));
  if exists (select 1 from public.rate_limits b
              where b.bucket = 'embed_breaker' and b.subject = '*' and b.window_start + make_interval(secs => b.count) > now()) then
    return 'breaker';
  end if;
  select coalesce(sum(r.count), 0) into u from public.rate_limits r where r.bucket = 'embed_user_day' and r.subject = p_user and r.window_start = day_w;
  if u >= p_user_day_limit then return 'user_cap'; end if;
  select coalesce(sum(r.count), 0) into m from public.rate_limits r where r.bucket = 'embed_search_min' and r.subject = '*' and r.window_start = min_w;
  if m >= p_minute_limit then return 'minute_cap'; end if;
  select coalesce(sum(r.count), 0) into s from public.rate_limits r where r.bucket = 'embed_search_day' and r.subject = '*' and r.window_start = day_w;
  select coalesce(sum(r.count), 0) into a from public.rate_limits r where r.bucket = 'embed_ask_day' and r.subject = '*' and r.window_start = day_w;
  if s >= p_search_day_limit or s + a >= p_total_day_limit then return 'budget'; end if;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('embed_user_day', p_user, day_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('embed_search_min', '*', min_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  insert into public.rate_limits as r (bucket, subject, window_start, count) values ('embed_search_day', '*', day_w, 1)
    on conflict (bucket, subject, window_start) do update set count = r.count + 1;
  return 'ok';
end $$;

-- Gives a reservation back after a TRANSIENT failure (a request that failed before the provider counted it).
create function public.gate_embedding_release(p_user text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  day_w timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  min_w timestamptz := date_trunc('minute', now());
begin
  update public.rate_limits set count = greatest(count - 1, 0) where bucket = 'embed_user_day' and subject = p_user and window_start = day_w;
  update public.rate_limits set count = greatest(count - 1, 0) where bucket = 'embed_search_min' and subject = '*' and window_start = min_w;
  update public.rate_limits set count = greatest(count - 1, 0) where bucket = 'embed_search_day' and subject = '*' and window_start = day_w;
end $$;

-- Circuit breaker: after a 429 from the embedding provider, skip it for p_seconds (search keeps working on FTS + trigram).
create function public.gate_embedding_breaker_trip(p_seconds integer)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_seconds < 1 or p_seconds > 86400 then raise exception 'invalid cool-down'; end if;
  delete from public.rate_limits where bucket = 'embed_breaker' and subject = '*';
  insert into public.rate_limits (bucket, subject, window_start, count) values ('embed_breaker', '*', now(), p_seconds);
end $$;

-- ------------------------------------------------------------------ grants: service role only, explicit
revoke all on function public.gate_take(text, text, integer, integer) from public, anon, authenticated;
revoke all on function public.gate_embedding_get(text) from public, anon, authenticated;
revoke all on function public.gate_embedding_store(text, jsonb, integer, integer) from public, anon, authenticated;
revoke all on function public.gate_embedding_reserve(text, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.gate_embedding_release(text) from public, anon, authenticated;
revoke all on function public.gate_embedding_breaker_trip(integer) from public, anon, authenticated;
grant execute on function public.gate_take(text, text, integer, integer) to service_role;
grant execute on function public.gate_embedding_get(text) to service_role;
grant execute on function public.gate_embedding_store(text, jsonb, integer, integer) to service_role;
grant execute on function public.gate_embedding_reserve(text, integer, integer, integer, integer) to service_role;
grant execute on function public.gate_embedding_release(text) to service_role;
grant execute on function public.gate_embedding_breaker_trip(integer) to service_role;
