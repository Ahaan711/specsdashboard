-- Supabase security advisor: rls_auto_enable() is SECURITY DEFINER and was callable via /rest/v1/rpc by anyone.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
