-- Network Directory: link a shared opportunity to a lead in the Leads Pipeline (by the lead's id, read-only) and to the meeting it came from.
-- No change to any existing table's data and no foreign key into the leads data.
alter table public.nd_deals add column if not exists lead_id text;
alter table public.nd_deals add column if not exists meeting_id uuid references public.nd_meetings(id) on delete set null;
create index if not exists nd_deals_lead_idx on public.nd_deals(lead_id) where lead_id is not null;
create index if not exists nd_deals_meeting_idx on public.nd_deals(meeting_id) where meeting_id is not null;
