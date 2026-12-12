-- PLAY EVERYDAY shared lesson library
-- Public can read published plans; signed-in contributors can submit pending plans.
-- Source documents and photos are stored in a private bucket.

create schema if not exists private;
grant usage on schema private to anon, authenticated;

create table if not exists public.lesson_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.lesson_plans (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 1 and 160),
  category text not null check (category in (
    '懷舊活動', '體適能/運動', '手工藝/藝術', '認知訓練',
    '音樂活動', '園藝活動', '社交/團康'
  )),
  theme text not null default '' check (char_length(theme) <= 160),
  duration_minutes integer check (duration_minutes is null or duration_minutes between 1 and 600),
  target text not null default '',
  goal text not null default '',
  materials text not null default '',
  preparation text not null default '',
  safety_notes text not null default '',
  warmup_minutes integer check (warmup_minutes is null or (warmup_minutes between 5 and 60 and warmup_minutes % 5 = 0)),
  warmup_steps text not null default '',
  main_minutes integer check (main_minutes is null or (main_minutes between 5 and 60 and main_minutes % 5 = 0)),
  main_steps text not null default '',
  closing_minutes integer check (closing_minutes is null or (closing_minutes between 5 and 60 and closing_minutes % 5 = 0)),
  closing_steps text not null default '',
  adaptations text not null default '',
  source_note text not null default '',
  post_activity_notes text not null default '',
  status text not null default 'pending' check (status in ('pending', 'published', 'rejected')),
  created_by uuid not null references auth.users(id) on delete cascade,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint published_plan_requires_review check (
    status <> 'published' or (reviewed_by is not null and reviewed_at is not null)
  )
);

create table if not exists public.lesson_attachments (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references public.lesson_plans(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id) on delete cascade,
  object_path text not null unique,
  original_name text not null,
  mime_type text not null check (mime_type in (
    'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  )),
  file_size_bytes bigint not null check (file_size_bytes > 0 and file_size_bytes <= 20971520),
  created_at timestamptz not null default now()
);

create index if not exists lesson_plans_published_created_idx
  on public.lesson_plans (created_at desc) where status = 'published';
create index if not exists lesson_plans_category_status_idx
  on public.lesson_plans (category, status);
create index if not exists lesson_plans_author_status_idx
  on public.lesson_plans (created_by, status);
create index if not exists lesson_attachments_lesson_id_idx
  on public.lesson_attachments (lesson_id);

create or replace function private.is_lesson_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.lesson_admins
    where user_id = (select auth.uid())
  );
$$;
revoke all on function private.is_lesson_admin() from public;
grant execute on function private.is_lesson_admin() to anon, authenticated;

create or replace function public.set_lesson_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
revoke all on function public.set_lesson_updated_at() from public;
drop trigger if exists lesson_plans_set_updated_at on public.lesson_plans;
create trigger lesson_plans_set_updated_at
  before update on public.lesson_plans
  for each row execute function public.set_lesson_updated_at();

alter table public.lesson_admins enable row level security;
alter table public.lesson_plans enable row level security;
alter table public.lesson_attachments enable row level security;

revoke all on public.lesson_admins from anon, authenticated;
revoke all on public.lesson_plans from anon, authenticated;
revoke all on public.lesson_attachments from anon, authenticated;
grant select on public.lesson_admins to authenticated;
grant select on public.lesson_plans to anon, authenticated;
grant insert, update, delete on public.lesson_plans to authenticated;
grant select on public.lesson_attachments to anon, authenticated;
grant insert, delete on public.lesson_attachments to authenticated;

drop policy if exists lesson_admins_read_self_or_admin on public.lesson_admins;
create policy lesson_admins_read_self_or_admin
  on public.lesson_admins for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_lesson_admin()));

drop policy if exists lesson_plans_read_published_or_owned on public.lesson_plans;
create policy lesson_plans_read_published_or_owned
  on public.lesson_plans for select to anon, authenticated
  using (status = 'published' or created_by = (select auth.uid()) or (select private.is_lesson_admin()));

drop policy if exists lesson_plans_submit_pending on public.lesson_plans;
create policy lesson_plans_submit_pending
  on public.lesson_plans for insert to authenticated
  with check (
    created_by = (select auth.uid()) and status = 'pending'
    and reviewed_by is null and reviewed_at is null
  );

drop policy if exists lesson_plans_update_pending_or_admin on public.lesson_plans;
create policy lesson_plans_update_pending_or_admin
  on public.lesson_plans for update to authenticated
  using ((select private.is_lesson_admin()) or (created_by = (select auth.uid()) and status = 'pending'))
  with check (
    (select private.is_lesson_admin()) or
    (created_by = (select auth.uid()) and status = 'pending' and reviewed_by is null and reviewed_at is null)
  );

drop policy if exists lesson_plans_delete_pending_or_admin on public.lesson_plans;
create policy lesson_plans_delete_pending_or_admin
  on public.lesson_plans for delete to authenticated
  using ((select private.is_lesson_admin()) or (created_by = (select auth.uid()) and status = 'pending'));

drop policy if exists lesson_attachments_read_owner_or_admin on public.lesson_attachments;
create policy lesson_attachments_read_owner_or_admin
  on public.lesson_attachments for select to authenticated
  using (uploaded_by = (select auth.uid()) or (select private.is_lesson_admin()));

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
      where p.id = lesson_id and p.created_by = (select auth.uid()) and p.status = 'pending'
    )
  );

drop policy if exists lesson_attachments_delete_own_pending_or_admin on public.lesson_attachments;
create policy lesson_attachments_delete_own_pending_or_admin
  on public.lesson_attachments for delete to authenticated
  using (
    (select private.is_lesson_admin()) or
    (uploaded_by = (select auth.uid()) and exists (
      select 1 from public.lesson_plans p
      where p.id = lesson_id and p.created_by = (select auth.uid()) and p.status = 'pending'
    ))
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'lesson-source-files', 'lesson-source-files', false, 20971520,
  array[
    'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]::text[]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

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

drop policy if exists lesson_source_files_read_own_or_admin on storage.objects;
create policy lesson_source_files_read_own_or_admin
  on storage.objects for select to authenticated
  using (
    bucket_id = 'lesson-source-files' and
    (split_part(name, '/', 1) = (select auth.uid())::text or (select private.is_lesson_admin()))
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
