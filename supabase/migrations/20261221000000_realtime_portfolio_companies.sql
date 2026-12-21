-- Instant sync for the /portfolio pages: broadcast changes to companies and company deletions.
-- Additive only; no data is touched.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='portfolio_companies') then
    alter publication supabase_realtime add table public.portfolio_companies;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='deleted_company_ids') then
    alter publication supabase_realtime add table public.deleted_company_ids;
  end if;
end$$;
