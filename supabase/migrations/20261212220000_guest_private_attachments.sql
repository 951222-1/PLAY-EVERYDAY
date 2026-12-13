-- Guest files are PRIVATE, UNSCANNED quarantine. No antivirus or automatic cleanup.
-- Existing text publication remains enabled; file capability is explicitly opt-in.
begin;
alter table private.public_submission_settings
  add column guest_attachments_enabled boolean not null default false,
  add column guest_global_bytes bigint not null default 268435456 check(guest_global_bytes between 1 and 1073741824),
  add column guest_daily_bytes bigint not null default 104857600 check(guest_daily_bytes between 1 and 1073741824),
  add column guest_max_uploads integer not null default 4 check(guest_max_uploads between 1 and 16);
alter table private.public_submission_challenges
  add column file_count smallint not null default 0 check(file_count between 0 and 3),
  add column files_authorized_at timestamptz;
alter table public.community_lessons
  add column file_count smallint not null default 0 check(file_count between 0 and 3);

create table private.guest_lesson_files (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references private.public_submission_challenges(id) on delete restrict,
  slot smallint not null check(slot between 0 and 2),
  name text not null check(char_length(name) between 1 and 180),
  mime text not null check(mime in ('image/jpeg','image/png','image/webp','application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  size bigint not null check(size between 1 and 20971520),
  status text not null default 'pending' check(status in ('pending','authorized','uploading','uploaded','failed')),
  object_path text unique,
  upload_nonce uuid,
  lease_until timestamptz,
  attempts smallint not null default 0 check(attempts between 0 and 3),
  reserved_bytes bigint not null default 0 check(reserved_bytes>=0),
  reserved_at timestamptz,
  uploaded_at timestamptz,
  sha256 text check(sha256 ~ '^[a-f0-9]{64}$'),
  scan_status text not null default 'unscanned' check(scan_status='unscanned'),
  created_at timestamptz not null default now(),
  unique(challenge_id,slot),
  check((reserved_bytes=0 and reserved_at is null) or (reserved_bytes>=size and reserved_at is not null)),
  check(status<>'uploaded' or (sha256 is not null and uploaded_at is not null and object_path is not null and upload_nonce is not null)),
  check(object_path is null or object_path=challenge_id::text||'/'||id::text||'/'||upload_nonce::text)
);
alter table private.guest_lesson_files enable row level security;
revoke all on private.guest_lesson_files from public, anon, authenticated, service_role;
create index guest_files_lease_idx on private.guest_lesson_files(lease_until) where status='uploading';
create index guest_files_reserved_idx on private.guest_lesson_files(reserved_at) where reserved_bytes>0;
comment on table private.guest_lesson_files is '私有未掃描附件；管理者下載後須先人工掃毒。保留額度包含失敗與過期嘗試，由管理者按精確 UUID 處理，不自動清理。';

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('lesson-guest-files', 'lesson-guest-files', false, 20971520,
  array['image/jpeg','image/png','image/webp','application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']::text[])
on conflict(id) do update set public=false, file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;
-- No storage.objects policy is added: only trusted service operations or Dashboard administration.

create or replace function private.guest_file_receipt(p_file private.guest_lesson_files)
returns jsonb language sql security invoker set search_path='' as $$
  select jsonb_build_object('slot',p_file.slot,'name',p_file.name,'mime',p_file.mime,'size',p_file.size,'stored',true,'scan_status','unscanned');
$$;
revoke all on function private.guest_file_receipt(private.guest_lesson_files) from public, anon, authenticated, service_role;

-- All callers acquire the SAME advisory lock as existing text prepare/publish, before row locks.
create or replace function private.prove_guest_challenge(p_challenge_id uuid,p_client_token text,p_nonce text)
returns private.public_submission_challenges language plpgsql security invoker set search_path='' as $$
declare v_row private.public_submission_challenges%rowtype; v_proof text;
begin
  if p_client_token is null or p_client_token!~'^[a-f0-9]{64}$' or p_nonce is null or p_nonce!~'^[a-f0-9]{1,8}$' then
    raise exception '附件驗證格式不正確。' using errcode='22023';
  end if;
  select * into v_row from private.public_submission_challenges where id=p_challenge_id for update;
  if not found or v_row.client_hash<>encode(extensions.digest(p_client_token,'sha256'),'hex') then
    raise exception '附件驗證未通過。' using errcode='22023';
  end if;
  v_proof:=encode(extensions.digest(v_row.id::text||':'||v_row.salt||':'||v_row.payload_hash||':'||p_nonce,'sha256'),'hex');
  if left(v_proof,4)<>'0000' then raise exception '附件防灌水檢查未完成。' using errcode='22023';end if;
  return v_row;
end;$$;
revoke all on function private.prove_guest_challenge(uuid,text,text) from public, anon, authenticated, service_role;

create or replace function private.check_guest_quota(p_extra bigint)
returns void language plpgsql security invoker set search_path='' as $$
declare v_settings private.public_submission_settings%rowtype; v_total bigint; v_daily bigint;
begin
  select * into v_settings from private.public_submission_settings where singleton;
  select coalesce(sum(reserved_bytes),0), coalesce(sum(reserved_bytes) filter(where reserved_at>now()-interval '24 hours'),0)
    into v_total,v_daily from private.guest_lesson_files;
  if p_extra is null or p_extra<1 or v_total+p_extra>v_settings.guest_global_bytes or v_daily+p_extra>v_settings.guest_daily_bytes then
    raise exception '私有附件保留額度已滿，請改送純文字或請管理者處理。' using errcode='P0001';
  end if;
end;$$;
revoke all on function private.check_guest_quota(bigint) from public, anon, authenticated, service_role;

create or replace function public.prepare_public_lesson_files(p_lesson jsonb,p_files jsonb,p_client_token text,p_honeypot text default '')
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='5s' set lock_timeout='2s' as $$
declare
  v_row private.public_submission_challenges%rowtype; v_challenge jsonb;
  v_file jsonb; v_manifest jsonb:='[]'::jsonb; v_slot integer:=0; v_name text; v_mime text; v_size bigint; v_ext text;
begin
  if p_files is null or jsonb_typeof(p_files)<>'array' or octet_length(p_files::text)>6000 then
    raise exception '附件清單格式不正確。' using errcode='22023';
  end if;
  if jsonb_array_length(p_files) not between 1 and 3 then raise exception '每份教案可附 1 至 3 個檔案。' using errcode='22023';end if;
  for v_file in select value from jsonb_array_elements(p_files) loop
    if jsonb_typeof(v_file)<>'object' then raise exception '附件欄位不正確。' using errcode='22023';end if;
    if (select count(*) from jsonb_object_keys(v_file))<>3 or not(v_file ?& array['name','mime','size'])
      or jsonb_typeof(v_file->'name')<>'string' or jsonb_typeof(v_file->'mime')<>'string' or jsonb_typeof(v_file->'size')<>'number' then
      raise exception '附件欄位不正確。' using errcode='22023';
    end if;
    v_name:=v_file->>'name'; v_mime:=v_file->>'mime';
    if char_length(v_name) not between 1 and 180 or v_name ~ '[[:cntrl:]/\\]' or (v_file->>'size')!~'^[0-9]{1,8}$' then
      raise exception '附件名稱或大小不正確。' using errcode='22023';
    end if;
    v_size:=(v_file->>'size')::bigint; v_ext:=lower(substring(v_name from '\.([^.]+)$'));
    if v_size not between 1 and 20971520 or v_ext is null or not coalesce(case v_ext
      when 'jpg' then v_mime='image/jpeg' when 'jpeg' then v_mime='image/jpeg' when 'png' then v_mime='image/png'
      when 'webp' then v_mime='image/webp' when 'pdf' then v_mime='application/pdf' when 'doc' then v_mime='application/msword'
      when 'docx' then v_mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document' else false end,false) then
      raise exception '附件類型或大小不支援；每檔上限 20 MiB。' using errcode='22023';
    end if;
    v_manifest:=v_manifest||jsonb_build_array(jsonb_build_object('slot',v_slot,'name',v_name,'mime',v_mime,'size',v_size));
    v_slot:=v_slot+1;
  end loop;
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  if not coalesce((select guest_attachments_enabled from private.public_submission_settings where singleton),false) then
    raise exception '免登入私有附件目前暫停，請改送純文字。' using errcode='42501';
  end if;
  -- Reuse unchanged text validation, enabled check and all challenge/client/IP/global quotas.
  v_challenge:=public.prepare_public_lesson(p_lesson,p_client_token,p_honeypot);
  select * into strict v_row from private.public_submission_challenges where id=(v_challenge->>'id')::uuid for update;
  update private.public_submission_challenges set
    file_count=v_slot, expires_at=now()+interval '30 minutes',
    payload_hash=encode(extensions.digest(jsonb_build_object('lesson',v_row.lesson,'files',v_manifest)::text,'sha256'),'hex')
    where id=v_row.id returning * into v_row;
  insert into private.guest_lesson_files(challenge_id,slot,name,mime,size)
    select v_row.id,(f->>'slot')::smallint,f->>'name',f->>'mime',(f->>'size')::bigint from jsonb_array_elements(v_manifest) f;
  return jsonb_build_object('id',v_row.id,'salt',v_row.salt,'payload_hash',v_row.payload_hash,'difficulty',4,'expires_at',v_row.expires_at,'files',v_manifest);
end;$$;
revoke all on function public.prepare_public_lesson_files(jsonb,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.prepare_public_lesson_files(jsonb,jsonb,text,text) to anon, authenticated;

create or replace function public.authorize_public_lesson_files(p_challenge_id uuid,p_client_token text,p_nonce text)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='5s' set lock_timeout='2s' as $$
declare v_row private.public_submission_challenges%rowtype; v_bytes bigint; v_count integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  if not coalesce((select enabled and guest_attachments_enabled from private.public_submission_settings where singleton),false) then
    raise exception '免登入私有附件目前暫停，請改送純文字。' using errcode='42501';
  end if;
  v_row:=private.prove_guest_challenge(p_challenge_id,p_client_token,p_nonce);
  if v_row.used_at is not null or v_row.expires_at<=now() or v_row.file_count=0 then raise exception '附件驗證已逾時或不適用，請重新送出。' using errcode='22023';end if;
  select count(*),sum(size) into v_count,v_bytes from private.guest_lesson_files where challenge_id=v_row.id;
  if v_count<>v_row.file_count then raise exception '附件清單不完整，請重新送出。' using errcode='22023';end if;
  if v_row.files_authorized_at is not null then return jsonb_build_object('authorized',true,'file_count',v_count);end if;
  perform private.check_guest_quota(v_bytes);
  update private.guest_lesson_files set reserved_bytes=size, reserved_at=now(), status='authorized' where challenge_id=v_row.id;
  update private.public_submission_challenges set files_authorized_at=now() where id=v_row.id;
  return jsonb_build_object('authorized',true,'file_count',v_count);
end;$$;
revoke all on function public.authorize_public_lesson_files(uuid,text,text) from public, anon, authenticated;
grant execute on function public.authorize_public_lesson_files(uuid,text,text) to anon, authenticated;

-- Preserve existing text behavior; never automatically purge file capabilities or reservations.
create or replace function public.prepare_public_lesson(p_lesson jsonb,p_client_token text,p_honeypot text default '')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_settings private.public_submission_settings%rowtype;
  v_row private.public_submission_challenges%rowtype;
  v_lesson jsonb; v_client text; v_ip text; v_ip_hash text; v_headers jsonb;
begin
  if p_client_token is null or p_client_token!~'^[a-f0-9]{64}$' or coalesce(p_honeypot,'')<>'' then
    raise exception '投稿驗證未通過，請重新整理後再試。' using errcode='22023';
  end if;
  v_lesson:=private.validate_public_lesson(p_lesson);
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  select * into v_settings from private.public_submission_settings where singleton;
  if not coalesce(v_settings.enabled,false) then raise exception '公開投稿目前暫停，請稍後再試。' using errcode='42501';end if;
  v_client:=encode(extensions.digest(p_client_token,'sha256'),'hex');
  v_headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  v_ip:=left(coalesce(v_headers->>'cf-connecting-ip',v_headers->>'x-real-ip',split_part(v_headers->>'x-forwarded-for',',',1),''),160);
  if v_ip<>'' then v_ip_hash:=encode(extensions.digest(v_settings.ip_salt||':'||v_ip,'sha256'),'hex');end if;
  -- Proxy/client identifiers are best-effort signals, NOT proof of identity.
  -- A server-side global quota still bounds writes if those signals are changed/spoofed.
  delete from private.public_submission_challenges c where c.created_at<now()-interval '2 days'
    and not exists(select 1 from private.guest_lesson_files f where f.challenge_id=c.id);
  if (select count(*) from private.public_submission_challenges where created_at>now()-interval '1 day')>=500
     or (select count(*) from private.public_submission_challenges where created_at>now()-interval '1 minute')>=30 then
    raise exception '目前投稿量較大，請稍後再試。' using errcode='P0001';
  end if;
  if exists(select 1 from private.public_submission_challenges where client_hash=v_client and used_at>now()-interval '1 minute')
     or (select count(*) from private.public_submission_challenges where client_hash=v_client and used_at>now()-interval '1 day')>=10
     or (select count(*) from private.public_submission_challenges where client_hash=v_client and created_at>now()-interval '10 minutes')>=5 then
    raise exception '投稿太頻繁，請至少等一分鐘後再試；每個瀏覽器每日上限 10 份。' using errcode='P0001';
  end if;
  if v_ip_hash is not null and (select count(*) from private.public_submission_challenges where ip_hash=v_ip_hash and used_at>now()-interval '1 day')>=30 then
    raise exception '此連線今日投稿已達上限，請明天再試。' using errcode='P0001';
  end if;
  if (select count(*) from public.community_lessons where created_at>now()-interval '1 day')>=100 then
    raise exception '網站今日投稿已達上限，請明天再試。' using errcode='P0001';
  end if;
  insert into private.public_submission_challenges(client_hash,ip_hash,payload_hash,lesson)
    values(v_client,v_ip_hash,encode(extensions.digest(v_lesson::text,'sha256'),'hex'),v_lesson) returning * into v_row;
  return jsonb_build_object('id',v_row.id,'salt',v_row.salt,'payload_hash',v_row.payload_hash,'difficulty',4,'expires_at',v_row.expires_at);
end;$$;
revoke all on function public.prepare_public_lesson(jsonb,text,text) from public, anon, authenticated;
grant execute on function public.prepare_public_lesson(jsonb,text,text) to anon, authenticated;


create or replace function public.guest_file_begin(p_challenge_id uuid,p_client_token text,p_nonce text,p_slot integer)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='5s' set lock_timeout='2s' as $$
declare v_row private.public_submission_challenges%rowtype; v_file private.guest_lesson_files%rowtype; v_settings private.public_submission_settings%rowtype; v_nonce uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  select * into v_settings from private.public_submission_settings where singleton;
  if not coalesce(v_settings.enabled and v_settings.guest_attachments_enabled,false) then
    raise exception '免登入私有附件目前暫停，請改送純文字。' using errcode='42501';
  end if;
  v_row:=private.prove_guest_challenge(p_challenge_id,p_client_token,p_nonce);
  if p_slot is null or p_slot not between 0 and 2 then raise exception '附件位置不正確。' using errcode='22023';end if;
  select * into v_file from private.guest_lesson_files where challenge_id=v_row.id and slot=p_slot for update;
  if not found then raise exception '附件不在已驗證清單中。' using errcode='22023';end if;
  if v_file.status='uploaded' then return private.guest_file_receipt(v_file);end if;
  if v_row.expires_at<=now() or v_row.used_at is not null or v_row.files_authorized_at is null or v_file.reserved_bytes<v_file.size or v_file.status='pending' then
    raise exception '附件尚未授權或驗證已逾時，請重新送出。' using errcode='22023';
  end if;
  if v_file.status='uploading' and v_file.lease_until>now() then raise exception '此附件正在上傳，請稍後重試。' using errcode='P0001';end if;
  if v_file.attempts>=3 then raise exception '此附件重試次數已達上限，請重新投稿或請管理者處理。' using errcode='P0001';end if;
  if (select count(*) from private.guest_lesson_files where status='uploading' and lease_until>now())>=v_settings.guest_max_uploads
    or exists(select 1 from private.guest_lesson_files where challenge_id=v_row.id and status='uploading' and lease_until>now()) then
    raise exception '私有附件服務忙碌，請稍後逐檔重試。' using errcode='P0001';
  end if;
  -- A previous attempt might have left a private object after an interrupted storage call.
  -- Reserve its possible bytes conservatively; NEVER free quota by merely expiring a lease.
  if v_file.upload_nonce is not null then
    perform private.check_guest_quota(v_file.size);
    update private.guest_lesson_files set reserved_bytes=reserved_bytes+size, reserved_at=now() where id=v_file.id;
  end if;
  v_nonce:=gen_random_uuid();
  update private.guest_lesson_files set status='uploading', upload_nonce=v_nonce,
    object_path=challenge_id::text||'/'||id::text||'/'||v_nonce::text,
    lease_until=now()+interval '120 seconds', attempts=attempts+1
    where id=v_file.id returning * into v_file;
  return jsonb_build_object('file_id',v_file.id,'bucket','lesson-guest-files','object_path',v_file.object_path,
    'name',v_file.name,'mime',v_file.mime,'size',v_file.size,'upload_nonce',v_file.upload_nonce,'slot',v_file.slot,'lease_until',v_file.lease_until);
end;$$;
revoke all on function public.guest_file_begin(uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.guest_file_begin(uuid,text,text,integer) to service_role;

create or replace function public.guest_file_finish(p_file_id uuid,p_upload_nonce uuid,p_size bigint,p_sha256 text)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='5s' set lock_timeout='2s' as $$
declare v_file private.guest_lesson_files%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  select * into v_file from private.guest_lesson_files where id=p_file_id for update;
  if not found or p_upload_nonce is null or v_file.upload_nonce is distinct from p_upload_nonce then
    raise exception '附件上傳批次不符，不能完成保存。' using errcode='22023';
  end if;
  -- Trusted Edge computes SHA-256 over the bounded actual binary body; SQL cannot scan object bytes.
  if p_size is null or p_size<>v_file.size or p_sha256 is null or p_sha256!~'^[a-f0-9]{64}$' then
    raise exception '附件實際大小或摘要不正確。' using errcode='22023';
  end if;
  if v_file.status='uploaded' then
    if v_file.sha256<>p_sha256 then raise exception '附件摘要與已保存檔案不符。' using errcode='22023';end if;
    return private.guest_file_receipt(v_file);
  end if;
  if v_file.status<>'uploading' or v_file.lease_until<=now() then raise exception '附件上傳批次已失效，請稍後重試。' using errcode='22023';end if;
  if not exists(select 1 from storage.objects where bucket_id='lesson-guest-files' and name=v_file.object_path
    and metadata->>'size'=p_size::text and metadata->>'mimetype'=v_file.mime) then
    raise exception '私有附件尚未完成儲存，請稍後重試。' using errcode='22023';
  end if;
  update private.guest_lesson_files set status='uploaded', uploaded_at=now(), sha256=p_sha256, lease_until=null where id=v_file.id returning * into v_file;
  return private.guest_file_receipt(v_file);
end;$$;
revoke all on function public.guest_file_finish(uuid,uuid,bigint,text) from public, anon, authenticated;
grant execute on function public.guest_file_finish(uuid,uuid,bigint,text) to service_role;

create or replace function public.guest_file_state(p_file_id uuid,p_upload_nonce uuid)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='5s' set lock_timeout='2s' as $$
declare v_file private.guest_lesson_files%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  select * into v_file from private.guest_lesson_files where id=p_file_id for update;
  if not found or p_upload_nonce is null or v_file.upload_nonce is distinct from p_upload_nonce then
    return jsonb_build_object('same_attempt',false,'status','stale');
  end if;
  return jsonb_build_object('same_attempt',true,'status',v_file.status,'receipt',
    case when v_file.status='uploaded' then private.guest_file_receipt(v_file) else null end);
end;$$;
revoke all on function public.guest_file_state(uuid,uuid) from public, anon, authenticated;
grant execute on function public.guest_file_state(uuid,uuid) to service_role;

create or replace function public.guest_file_fail(p_file_id uuid,p_upload_nonce uuid)
returns jsonb language plpgsql security definer set search_path='' set statement_timeout='5s' set lock_timeout='2s' as $$
declare v_file private.guest_lesson_files%rowtype;
begin
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  select * into v_file from private.guest_lesson_files where id=p_file_id for update;
  if not found or p_upload_nonce is null or v_file.upload_nonce is distinct from p_upload_nonce or v_file.status not in ('uploading','failed') then
    return jsonb_build_object('failed',false);
  end if;
  update private.guest_lesson_files set status='failed', lease_until=null where id=v_file.id;
  return jsonb_build_object('failed',true);
end;$$;
revoke all on function public.guest_file_fail(uuid,uuid) from public, anon, authenticated;
grant execute on function public.guest_file_fail(uuid,uuid) to service_role;

create or replace function public.publish_public_lesson(p_challenge_id uuid,p_client_token text,p_nonce text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_row private.public_submission_challenges%rowtype;v_public public.community_lessons%rowtype;v_client text;v_proof text;v_count integer;v_uploaded integer;
begin
  if p_client_token is null or p_client_token!~'^[a-f0-9]{64}$' or p_nonce is null or p_nonce!~'^[a-f0-9]{1,8}$' then
    raise exception '投稿驗證格式不正確。' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(11291,6671);
  if not coalesce((select enabled from private.public_submission_settings where singleton),false) then
    raise exception '公開投稿目前暫停，請稍後再試。' using errcode='42501';
  end if;
  select * into v_row from private.public_submission_challenges where id=p_challenge_id for update;
  v_client:=encode(extensions.digest(p_client_token,'sha256'),'hex');
  if not found or v_row.client_hash<>v_client then raise exception '投稿驗證未通過。' using errcode='22023';end if;
  if v_row.used_at is not null then
    select * into v_public from public.community_lessons where id=v_row.id;
    if not found then raise exception '這份投稿已被移除。' using errcode='22023';end if;
    return to_jsonb(v_public);
  end if;
  if v_row.expires_at<=now() then raise exception '投稿驗證已逾時，請重新送出。' using errcode='22023';end if;
  v_proof:=encode(extensions.digest(v_row.id::text||':'||v_row.salt||':'||v_row.payload_hash||':'||p_nonce,'sha256'),'hex');
  if left(v_proof,4)<>'0000' then raise exception '防灌水檢查未完成，請重新送出。' using errcode='22023';end if;
  -- Private metadata never enters the public row. Every declared slot must be uploaded.
  select count(*),count(*) filter(where status='uploaded') into v_count,v_uploaded
    from private.guest_lesson_files where challenge_id=v_row.id;
  if v_uploaded<>v_row.file_count or v_count<>v_row.file_count or (v_row.file_count>0 and v_row.files_authorized_at is null) then
    raise exception '私有附件尚未全部保存，請保留文字與檔案並完成上傳。' using errcode='22023';
  end if;
  -- Recheck quotas while holding the same lock; concurrent challenges cannot bypass them.
  if exists(select 1 from private.public_submission_challenges where client_hash=v_client and used_at>now()-interval '1 minute')
     or (select count(*) from private.public_submission_challenges where client_hash=v_client and used_at>now()-interval '1 day')>=10
     or (v_row.ip_hash is not null and (select count(*) from private.public_submission_challenges where ip_hash=v_row.ip_hash and used_at>now()-interval '1 day')>=30)
     or (select count(*) from public.community_lessons where created_at>now()-interval '1 day')>=100 then
    raise exception '投稿頻率已達上限，請稍後或明天再試。' using errcode='P0001';
  end if;
  insert into public.community_lessons(id,title,category,lesson,file_count)
    values(v_row.id,v_row.lesson->>'title',v_row.lesson->>'category',v_row.lesson,v_row.file_count) returning * into v_public;
  update private.public_submission_challenges set used_at=now(),lesson='{}'::jsonb where id=v_row.id;
  return to_jsonb(v_public);
end;$$;
revoke all on function public.publish_public_lesson(uuid,text,text) from public, anon, authenticated;
grant execute on function public.publish_public_lesson(uuid,text,text) to anon, authenticated;

notify pgrst,'reload schema';
commit;
