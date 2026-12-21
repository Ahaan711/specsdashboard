-- Pipeline Tracker documents move from JSON rows in shared_state to this private Storage bucket.
insert into storage.buckets (id, name, public, file_size_limit)
values ('pcf-documents', 'pcf-documents', false, 52428800)
on conflict (id) do nothing;

drop policy if exists "pcf-documents anon rw" on storage.objects;
create policy "pcf-documents anon rw" on storage.objects
  for all to anon, authenticated
  using (bucket_id = 'pcf-documents')
  with check (bucket_id = 'pcf-documents');

-- Already applied: the 3s default made large shared_state reads/writes time out right after a restore.
alter role anon set statement_timeout = '30s';
notify pgrst, 'reload config';
