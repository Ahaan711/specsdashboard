-- Network Directory: deals an organisation has done, sent to us, or we sent to them. Free text; no link to the tracker.
create table if not exists public.nd_deals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.nd_orgs(id) on delete cascade,
  company_name text not null,
  kind text not null default 'Done by them',
  role text,
  deal_date date,
  size_cr numeric,
  sector text,
  status text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists nd_deals_org_idx on public.nd_deals(org_id);
drop trigger if exists nd_deals_touch on public.nd_deals;
create trigger nd_deals_touch before update on public.nd_deals for each row execute function public.nd_touch_updated_at();
alter table public.nd_deals enable row level security;
do $$
declare t text := 'nd_deals';
begin
  begin execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t||' read', t); exception when duplicate_object then null; end;
  begin execute format('create policy %I on public.%I for insert to anon, authenticated with check (true)', t||' insert', t); exception when duplicate_object then null; end;
  begin execute format('create policy %I on public.%I for update to anon, authenticated using (true) with check (true)', t||' update', t); exception when duplicate_object then null; end;
end $$;
