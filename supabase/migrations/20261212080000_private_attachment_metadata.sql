-- Keep original lesson-plan attachments private, including their metadata.
revoke select on public.lesson_attachments from anon;
drop policy if exists lesson_attachments_read_published_or_owned on public.lesson_attachments;
drop policy if exists lesson_attachments_read_owner_or_admin on public.lesson_attachments;
create policy lesson_attachments_read_owner_or_admin
  on public.lesson_attachments for select to authenticated
  using (uploaded_by = (select auth.uid()) or (select private.is_lesson_admin()));

drop policy if exists lesson_source_files_upload_own_folder on storage.objects;
create policy lesson_source_files_upload_own_folder
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'lesson-source-files'
    and split_part(name, '/', 1) = (select auth.uid())::text
    and split_part(name, '/', 3) <> ''
    and array_length(string_to_array(name, '/'), 1) = 3
    and exists (
      select 1 from public.lesson_plans p
      where p.id::text = split_part(name, '/', 2)
        and p.created_by = (select auth.uid())
        and p.status = 'pending'
    )
  );

drop policy if exists lesson_attachments_add_to_own_pending_plan on public.lesson_attachments;
create policy lesson_attachments_add_to_own_pending_plan
  on public.lesson_attachments for insert to authenticated
  with check (
    uploaded_by = (select auth.uid())
    and split_part(object_path, '/', 1) = (select auth.uid())::text
    and split_part(object_path, '/', 2) = lesson_id::text
    and split_part(object_path, '/', 3) <> ''
    and array_length(string_to_array(object_path, '/'), 1) = 3
    and exists (
      select 1 from public.lesson_plans p
      where p.id = lesson_id
        and p.created_by = (select auth.uid())
        and p.status = 'pending'
    )
  );

drop policy if exists lesson_source_files_delete_own_or_admin on storage.objects;
create policy lesson_source_files_delete_own_or_admin
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'lesson-source-files'
    and (
      (select private.is_lesson_admin()) or (
        split_part(name, '/', 1) = (select auth.uid())::text
        and split_part(name, '/', 3) <> ''
        and array_length(string_to_array(name, '/'), 1) = 3
        and exists (
          select 1 from public.lesson_plans p
          where p.id::text = split_part(name, '/', 2)
            and p.created_by = (select auth.uid())
            and p.status = 'pending'
        )
      )
    )
  );
