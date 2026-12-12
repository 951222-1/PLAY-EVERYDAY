-- Guest text submissions, immediately public. No Auth accounts and no storage writes.
-- Keep lesson_plans / lesson_attachments and their read-only grants untouched.
begin;
create schema if not exists private;
create table if not exists public.community_lessons (
  id uuid primary key,
  title text not null check (char_length(title) between 2 and 120),
  category text not null check (category in ('懷舊活動','體適能/運動','手工藝/藝術','認知訓練','音樂活動','園藝活動','社交/團康')),
  lesson jsonb not null check (jsonb_typeof(lesson)='object' and octet_length(lesson::text)<=24000),
  created_at timestamptz not null default now()
);
alter table public.community_lessons enable row level security;
revoke all on public.community_lessons from public, anon, authenticated;
grant select on public.community_lessons to anon, authenticated;
drop policy if exists community_lessons_public_read on public.community_lessons;
create policy community_lessons_public_read on public.community_lessons for select to anon, authenticated using (true);
create index if not exists community_lessons_created_idx on public.community_lessons(created_at desc);
comment on table public.community_lessons is 'PLAY EVERYDAY guest public text lessons; migration 20261212210000; no creator identifiers or private attachments';

create table if not exists private.public_submission_settings (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false,
  ip_salt text not null default encode(extensions.gen_random_bytes(32),'hex')
);
insert into private.public_submission_settings(singleton) values(true) on conflict do nothing;
create table if not exists private.public_submission_challenges (
  id uuid primary key default gen_random_uuid(),
  client_hash text not null,
  ip_hash text,
  salt text not null default encode(extensions.gen_random_bytes(32),'hex'),
  payload_hash text not null,
  lesson jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now()+interval '10 minutes'),
  used_at timestamptz
);
create index if not exists public_challenge_client_idx on private.public_submission_challenges(client_hash,created_at);
create index if not exists public_challenge_ip_idx on private.public_submission_challenges(ip_hash,created_at);
create index if not exists public_challenge_created_idx on private.public_submission_challenges(created_at);
alter table private.public_submission_settings enable row level security;
alter table private.public_submission_challenges enable row level security;
revoke all on private.public_submission_settings, private.public_submission_challenges from public, anon, authenticated;

create or replace function private.validate_public_lesson(p_lesson jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_key text; v_text text; v_limit int; v_num int; v_result jsonb:='{}'::jsonb;
  v_text_fields text[]:=array['title','category','theme','target','goal','materials','preparation','safety_notes','warmup_steps','main_steps','closing_steps','adaptations','source_note','post_activity_notes'];
  v_time_fields text[]:=array['duration_minutes','warmup_minutes','main_minutes','closing_minutes'];
begin
  if p_lesson is null or jsonb_typeof(p_lesson)<>'object' or octet_length(p_lesson::text)>24000 then
    raise exception '教案格式不正確或整份長度超過上限。' using errcode='22023';
  end if;
  for v_key in select jsonb_object_keys(p_lesson) loop
    if not(v_key=any(v_text_fields) or v_key=any(v_time_fields)) then
      raise exception '投稿含有不支援的欄位。' using errcode='22023';
    end if;
  end loop;
  foreach v_key in array v_text_fields loop
    if p_lesson ? v_key and jsonb_typeof(p_lesson->v_key) not in ('string','null') then
      raise exception '教案欄位必須是文字。' using errcode='22023';
    end if;
    v_text:=btrim(coalesce(p_lesson->>v_key,''));
    v_limit:=case v_key when 'title' then 120 when 'category' then 40 when 'theme' then 160 when 'target' then 1000 when 'source_note' then 1000 when 'warmup_steps' then 3000 when 'main_steps' then 3000 when 'closing_steps' then 3000 else 2000 end;
    if char_length(v_text)>v_limit or v_text ~ '<[^>]*>' then
      raise exception '教案欄位長度超過上限或包含 HTML。請使用純文字。' using errcode='22023';
    end if;
    v_result:=v_result||jsonb_build_object(v_key,v_text);
  end loop;
  if char_length(v_result->>'title')<2 then raise exception '教案名稱至少需要 2 個字。' using errcode='22023';end if;
  if not((v_result->>'category')=any(array['懷舊活動','體適能/運動','手工藝/藝術','認知訓練','音樂活動','園藝活動','社交/團康'])) then
    raise exception '請選擇支援的活動類別。' using errcode='22023';
  end if;
  if v_result->>'goal'='' then raise exception '請填寫活動目標。' using errcode='22023';end if;
  if v_result->>'main_steps'='' then raise exception '請填寫主要活動步驟。' using errcode='22023';end if;
  foreach v_key in array v_time_fields loop
    if not(p_lesson ? v_key) or p_lesson->v_key='null'::jsonb then
      v_result:=v_result||jsonb_build_object(v_key,null);
    else
      v_text:=p_lesson->>v_key;
      if jsonb_typeof(p_lesson->v_key)<>'number' or v_text!~'^[0-9]+$' or char_length(v_text)>3 then
        raise exception '活動時間不正確。' using errcode='22023';
      end if;
      v_num:=v_text::int;
      if v_num<1 or v_num>600 or (v_key<>'duration_minutes' and (v_num<5 or v_num>60 or v_num%5<>0)) then
        raise exception '活動時間不正確。' using errcode='22023';
      end if;
      v_result:=v_result||jsonb_build_object(v_key,v_num);
    end if;
  end loop;
  if octet_length(v_result::text)>24000 then raise exception '整份教案長度超過上限。' using errcode='22023';end if;
  return v_result;
end;$$;
revoke all on function private.validate_public_lesson(jsonb) from public, anon, authenticated;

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
  delete from private.public_submission_challenges where created_at<now()-interval '2 days';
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

create or replace function public.publish_public_lesson(p_challenge_id uuid,p_client_token text,p_nonce text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_row private.public_submission_challenges%rowtype;v_public public.community_lessons%rowtype;v_client text;v_proof text;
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
  -- Recheck quotas while holding the same lock; concurrent challenges cannot bypass them.
  if exists(select 1 from private.public_submission_challenges where client_hash=v_client and used_at>now()-interval '1 minute')
     or (select count(*) from private.public_submission_challenges where client_hash=v_client and used_at>now()-interval '1 day')>=10
     or (v_row.ip_hash is not null and (select count(*) from private.public_submission_challenges where ip_hash=v_row.ip_hash and used_at>now()-interval '1 day')>=30)
     or (select count(*) from public.community_lessons where created_at>now()-interval '1 day')>=100 then
    raise exception '投稿頻率已達上限，請稍後或明天再試。' using errcode='P0001';
  end if;
  insert into public.community_lessons(id,title,category,lesson)
    values(v_row.id,v_row.lesson->>'title',v_row.lesson->>'category',v_row.lesson) returning * into v_public;
  update private.public_submission_challenges set used_at=now(),lesson='{}'::jsonb where id=v_row.id;
  return to_jsonb(v_public);
end;$$;
revoke all on function public.publish_public_lesson(uuid,text,text) from public, anon, authenticated;
grant execute on function public.publish_public_lesson(uuid,text,text) to anon, authenticated;
notify pgrst,'reload schema';
commit;
