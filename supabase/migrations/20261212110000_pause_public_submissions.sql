-- Public release is browse-only until Google OAuth and attachment safety flow are configured.
-- Preserve read access to published lesson plans, but disable all user-managed writes.
revoke insert, update, delete on public.lesson_plans from authenticated;
revoke insert, delete on public.lesson_attachments from authenticated;

drop policy if exists lesson_plans_submit_pending on public.lesson_plans;
drop policy if exists lesson_plans_update_pending_or_admin on public.lesson_plans;
drop policy if exists lesson_plans_delete_pending_or_admin on public.lesson_plans;
drop policy if exists lesson_attachments_add_to_own_pending_plan on public.lesson_attachments;
drop policy if exists lesson_attachments_delete_own_pending_or_admin on public.lesson_attachments;
drop policy if exists lesson_source_files_upload_own_folder on storage.objects;
drop policy if exists lesson_source_files_delete_own_or_admin on storage.objects;
