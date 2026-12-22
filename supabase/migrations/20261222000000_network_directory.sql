-- Network Directory (stage 1): auditors, lead managers, finance companies and the companies they audit / lead-manage.
-- Separate from shared_state, so it cannot affect the Leads Pipeline records.
create table if not exists public.nd_orgs (
  id uuid primary key default gen_random_uuid(),
  type text not null,
  name text not null,
  name_key text not null,
  city text, state text, frn text, reg_no text, firm_type text, network text, parent text, hq text,
  depth text, notable text, assessment text,
  stats jsonb not null default '{}'::jsonb,
  extra jsonb not null default '{}'::jsonb,
  met boolean not null default false,
  source text not null default 'manual',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (type, name_key)
);
create table if not exists public.nd_companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_key text not null unique,
  status text, sector text, city text, state text,
  auditor_text text, lead_managers_text text, listing_date text, fy text,
  issue_size numeric, revenue numeric, ebitda numeric, ebitda_margin numeric, pat numeric, pat_margin numeric,
  net_worth numeric, total_debt numeric, debt_equity numeric,
  screen text, promoters text, business text,
  extra jsonb not null default '{}'::jsonb,
  source text not null default 'manual',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create table if not exists public.nd_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.nd_orgs(id) on delete cascade,
  company_id uuid not null references public.nd_companies(id) on delete cascade,
  role text not null check (role in ('auditor','lead_manager')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (org_id, company_id, role)
);
create index if not exists nd_links_org_idx on public.nd_links(org_id);
create index if not exists nd_links_company_idx on public.nd_links(company_id);

create or replace function public.nd_touch_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists nd_orgs_touch on public.nd_orgs;
create trigger nd_orgs_touch before update on public.nd_orgs for each row execute function public.nd_touch_updated_at();
drop trigger if exists nd_companies_touch on public.nd_companies;
create trigger nd_companies_touch before update on public.nd_companies for each row execute function public.nd_touch_updated_at();

alter table public.nd_orgs enable row level security;
alter table public.nd_companies enable row level security;
alter table public.nd_links enable row level security;
-- Same access model as the rest of the app (public key). No delete policy: removals are soft (deleted_at).
do $$
declare t text;
begin
  foreach t in array array['nd_orgs','nd_companies','nd_links'] loop
    begin execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t||' read', t); exception when duplicate_object then null; end;
    begin execute format('create policy %I on public.%I for insert to anon, authenticated with check (true)', t||' insert', t); exception when duplicate_object then null; end;
    begin execute format('create policy %I on public.%I for update to anon, authenticated using (true) with check (true)', t||' update', t); exception when duplicate_object then null; end;
  end loop;
end $$;
