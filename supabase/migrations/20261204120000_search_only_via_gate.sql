-- The Edge Function `search` becomes the ONLY public entry to search (owner decision, security design notes).
-- anon/authenticated lose EXECUTE on the two public search RPCs; the function calls them with the service role.
-- The wrappers stay SECURITY DEFINER with the same visibility rules, so nothing else changes. The function never passes
-- the `options` argument (the wrappers honour it for privileged callers only).
--
-- Order of rollout: merge -> apply migrations -> deploy the function -> smoke test. The site and the keep-alive workflow
-- are switched to the function in the same PR. Until the function is deployed, direct RPC calls fail by design.
revoke execute on function public.search_documents(text, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.search_facets(text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.search_documents(text, jsonb, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.search_facets(text, jsonb, jsonb, jsonb) to service_role;
