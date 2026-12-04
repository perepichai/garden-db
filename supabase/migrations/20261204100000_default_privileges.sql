-- Default privileges (owner decision 2026-12-04, from the security re-review): FUTURE tables and functions created by the
-- migration role must not be reachable by anon/authenticated until a migration grants exactly what is needed.
--
-- Before: new tables in `public` were born with TRUNCATE/REFERENCES/TRIGGER/MAINTAIN for anon, authenticated and
-- service_role (privileges `Dxtm`), and new functions were executable by PUBLIC (PostgreSQL's built-in default), i.e.
-- by anon. Existing objects are NOT touched here; they already have explicit grants (migrations B2/B3 and later).
--
-- After this migration every new table/function starts closed. Each migration that creates one must say, explicitly:
--   grant select (...) on public.t to anon, authenticated;        -- only the columns the site needs, plus an RLS policy
--   grant execute on function public.f(...) to service_role;      -- or to anon only when the function is a public gate
--
-- Only objects created by the role `postgres` (the migration role) are affected. Objects created by supabase_admin
-- (the dashboard's internal role) keep Supabase's defaults; that role is not used by this project's migrations.

-- tables: nothing for anon/authenticated by default; the service role keeps full access
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from service_role;
alter default privileges for role postgres in schema public grant select, insert, update, delete on tables to service_role;

-- sequences (identity/serial columns): same idea
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

-- functions: PostgreSQL grants EXECUTE to PUBLIC on every new function unless revoked. This default is global (no schema
-- qualifier): a per-schema revoke cannot remove PUBLIC's built-in default, so it applies to every schema `postgres` creates
-- functions in (public, private). The service role keeps EXECUTE on new functions in public.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public grant execute on functions to service_role;
