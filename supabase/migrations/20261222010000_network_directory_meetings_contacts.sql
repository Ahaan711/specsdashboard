-- Network Directory (stage 2): meeting notes and contacts per organisation. Separate from shared_state.
create table if not exists public.nd_meetings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.nd_orgs(id) on delete cascade,
  meeting_date date not null,
  our_attendees text,
  their_attendees text,
  notes text,
  next_steps text,
  follow_up_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create table if not exists public.nd_contacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.nd_orgs(id) on delete cascade,
  name text not null,
  role text, email text, phone text, notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists nd_meetings_org_idx on public.nd_meetings(org_id);
create index if not exists nd_contacts_org_idx on public.nd_contacts(org_id);
drop trigger if exists nd_meetings_touch on public.nd_meetings;
create trigger nd_meetings_touch before update on public.nd_meetings for each row execute function public.nd_touch_updated_at();
drop trigger if exists nd_contacts_touch on public.nd_contacts;
create trigger nd_contacts_touch before update on public.nd_contacts for each row execute function public.nd_touch_updated_at();
alter table public.nd_meetings enable row level security;
alter table public.nd_contacts enable row level security;
-- Same access model as the rest of the app. No delete policy: removals are soft (deleted_at).
do $$
declare t text;
begin
  foreach t in array array['nd_meetings','nd_contacts'] loop
    begin execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t||' read', t); exception when duplicate_object then null; end;
    begin execute format('create policy %I on public.%I for insert to anon, authenticated with check (true)', t||' insert', t); exception when duplicate_object then null; end;
    begin execute format('create policy %I on public.%I for update to anon, authenticated using (true) with check (true)', t||' update', t); exception when duplicate_object then null; end;
  end loop;
end $$;
