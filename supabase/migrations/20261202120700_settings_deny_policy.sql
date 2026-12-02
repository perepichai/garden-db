-- `settings` is internal: read by SECURITY DEFINER functions and service_role only.
-- Make that explicit with a deny-all policy for the API roles (silences the "RLS enabled, no policy" notice).
create policy settings_no_public_access on public.settings
  for all to anon, authenticated
  using (false) with check (false);

comment on table public.settings is
  'Internal tuning (search weights, RRF k, snippet length...). Never exposed through the Data API.';

-- ACCEPTED ADVISOR WARNING (0028/0029): public.search_documents() is SECURITY DEFINER and executable by
-- anon/authenticated ON PURPOSE. anon has no SELECT on text columns (copyright rule: only snippets, summaries
-- and links are public), so this function is the single public search path. It returns metadata + a short
-- snippet of answers/fragments only (never questions) and filters hidden documents/sources/videos.
comment on function public.search_documents(text, extensions.vector, jsonb, integer, jsonb) is
  'Hybrid search (vector + full-text + trigram, RRF). PUBLIC BY DESIGN (security definer): returns metadata and a snippet from answers/fragments only, never questions. Highlight sentinels: U+E000/U+E001.';
