const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const modulePath = path.resolve(__dirname, '../supabase/functions/guest-lesson-files/index.ts');
const load = () => import(require('node:url').pathToFileURL(modulePath).href);
const challenge = '11111111-1111-4111-8111-111111111111';
const fileId = '22222222-2222-4222-8222-222222222222';
const uploadNonce = '33333333-3333-4333-8333-333333333333';
const token = 'a'.repeat(64);
const manifest = { file_id: fileId, bucket: 'lesson-guest-files', object_path: `${challenge}/${fileId}/${uploadNonce}`, name: '活動.pdf', mime: 'application/pdf', size: 12, upload_nonce: uploadNonce, slot: 0 };
const pdf = Buffer.from('%PDF-1.7\nabc');
const receipt = { slot: 0, name: manifest.name, mime: manifest.mime, size: 12, stored: true, scan_status: 'unscanned' };
function request(body = pdf, extra = {}) {
  return new Request('https://example.test/functions/v1/guest-lesson-files', { method: 'POST', headers: { 'content-type': manifest.mime, 'x-lesson-challenge': challenge, 'x-lesson-token': token, 'x-lesson-proof': 'abc', 'x-file-slot': '0', ...extra }, body, duplex: 'half' });
}
function io(overrides = {}) {
  const calls = [];
  return { calls, async rpc(name, args) { calls.push([name, args]); if (name === 'guest_file_begin') return { ...manifest }; if (name === 'guest_file_finish') return { ...receipt }; if (name === 'guest_file_state') return { status: 'uploading', same_attempt: true }; return { failed: true }; }, async upload(...args) { calls.push(['upload', ...args]); return { created: true }; }, async remove(...args) { calls.push(['remove', ...args]); }, ...overrides };
}
test('successful upload authorizes before consuming binary and returns only an unscanned receipt', async () => {
  const { createHandler } = await load();
  const backend = io();
  const result = await createHandler(backend)(request());
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), receipt);
  assert.deepEqual(backend.calls.map(c => c[0]), ['guest_file_begin', 'upload', 'guest_file_finish']);
  assert.equal(backend.calls[0][1].p_nonce, 'abc');
  assert.equal(backend.calls[1][1].bucket, 'lesson-guest-files');
  assert.equal(backend.calls[2][1].p_size, 12);
  assert.match(backend.calls[2][1].p_sha256, /^[a-f0-9]{64}$/);
});

test('validation rejects mismatched length, MIME, signatures and forbidden filenames before storage', async () => {
  const { createHandler, validateFile } = await load();
  assert.equal(typeof validateFile, 'function');
  for (const item of [ { ...manifest, name: '../活動.pdf' }, { ...manifest, mime: 'image/png' }, { ...manifest, size: 13 }, { ...manifest, name: 'evil.exe' } ]) {
    assert.throws(() => validateFile(pdf, item), /附件/);
  }
  assert.throws(() => validateFile(Buffer.from('not a PDF!!!'), manifest), /附件/);
  const backend = io();
  const result = await createHandler(backend)(request(pdf, { 'content-type': 'image/png' }));
  assert.equal(result.status, 400);
  assert.equal(backend.calls.some(c => c[0] === 'upload'), false);
});

test('streamed length is bounded even without Content-Length and reads have a deadline', async () => {
  const { createHandler } = await load();
  const backend = io();
  const result = await createHandler(backend)(request(Buffer.alloc(13)));
  assert.equal(result.status, 413);
  assert.equal(backend.calls.some(c => c[0] === 'upload'), false);
  let cancelled = false;
  const stalled = new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() { cancelled = true; } });
  const start = Date.now();
  const timed = await createHandler(io(), { bodyTimeoutMs: 15 })(request(stalled));
  assert.equal(timed.status, 408);
  assert.ok(Date.now() - start < 1000);
  assert.equal(cancelled, true);
  const big = io();
  assert.equal((await createHandler(big)(request(pdf, { 'content-length': '20971521' }))).status, 413);
  assert.deepEqual(big.calls, []);
});

test('HTTP methods and preflight do not require or exercise a capability', async () => {
  const { createHandler } = await load(); const backend = io();
  const handler = createHandler(backend);
  assert.equal((await handler(new Request('https://example.test', { method: 'OPTIONS' }))).status, 204);
  assert.equal((await handler(new Request('https://example.test'))).status, 405);
  assert.deepEqual(backend.calls, []);
});

function docx(names = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']) {
  const locals = [], directories = []; let offset = 0;
  for (const name of names) {
    const n = Buffer.from(name), data = Buffer.from('<xml/>');
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(offset, 42);
    locals.push(local, n, data); directories.push(cd, n); offset += local.length + n.length + data.length;
  }
  const central = Buffer.concat(directories), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
test('all allowed format signatures are identified, including bounded DOCX ZIP directory inspection', async () => {
  const { validateFile } = await load();
  const samples = [ ['a.jpg', 'image/jpeg', Buffer.from([255,216,255,224])], ['a.png', 'image/png', Buffer.from([137,80,78,71,13,10,26,10])], ['a.webp','image/webp', Buffer.from('RIFF\x04\0\0\0WEBP')], ['a.doc','application/msword', Buffer.from([208,207,17,224,161,177,26,225])], ['a.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',docx()] ];
  for (const [name,mime,bytes] of samples) assert.equal(validateFile(bytes, {name,mime,size:bytes.length}), true, name);
  for (const bad of [docx(['word/document.xml']), docx(['[Content_Types].xml','_rels/.rels','../word/document.xml']), docx().subarray(0, 80), Buffer.from('PK\x03\x04 word/document.xml [Content_Types].xml')]) {
    assert.throws(() => validateFile(bad, { name: 'a.docx', mime: samples[4][1], size: bad.length }), /附件/);
  }
});

test('uploaded retry returns a sanitized receipt without consuming or reuploading body', async () => {
  const { createHandler } = await load();
  const backend = io({ rpc: async () => ({ ...receipt, object_path: 'PRIVATE', signed_url: 'SECRET' }) });
  const result = await createHandler(backend)(request());
  assert.equal(result.status, 200); assert.deepEqual(await result.json(), receipt);
  assert.equal(backend.calls.length, 0);
});

test('lost finalize reply recovers uploaded state; unknown state is neither deleted nor failed', async () => {
  const { createHandler } = await load();
  for (const known of [true, false]) {
    const backend = io(); const base = backend.rpc;
    backend.rpc = async (name, args) => {
      if (name === 'guest_file_finish') { backend.calls.push([name,args]); throw new Error('SECRET signed_url'); }
      if (name === 'guest_file_state') { backend.calls.push([name,args]); if (!known) throw new Error('unknown'); return { status: 'uploaded', same_attempt: true, receipt }; }
      return base(name,args);
    };
    const result = await createHandler(backend)(request());
    assert.equal(result.status, known ? 200 : 503);
    const body = await result.text(); assert.ok(!body.includes('SECRET'));
    assert.equal(backend.calls.some(c => ['remove','guest_file_fail'].includes(c[0])), false);
  }
});

test('known failed finalize deletes only confirmed new object after nonce-bound fail acknowledgement', async () => {
  const { createHandler } = await load(); const backend = io(); const base = backend.rpc;
  backend.rpc = async (name,args) => { if (name === 'guest_file_finish') { backend.calls.push([name,args]); throw new Error('reject'); } return base(name,args); };
  const result = await createHandler(backend)(request());
  assert.equal(result.status, 503);
  assert.deepEqual(backend.calls.map(c=>c[0]), ['guest_file_begin','upload','guest_file_finish','guest_file_state','guest_file_fail','remove']);
});

test('service I/O has an enforced deadline and manifest paths cannot escape the fixed private bucket', async () => {
  const { createHandler } = await load();
  const hung = createHandler(io({ rpc: () => new Promise(() => {}) }), { ioTimeoutMs: 15 });
  // Also put a test deadline around the real entrypoint to detect an absent handler deadline.
  const result = await Promise.race([hung(request()), new Promise(resolve => setTimeout(() => resolve(null), 200))]);
  assert.ok(result, 'service authorization must be bounded'); assert.equal(result.status, 503);
  for (const bad of [{...manifest,bucket:'public'}, {...manifest,object_path:'../../other'}, {...manifest,slot:2}]) {
    const backend = io({ rpc: async () => bad });
    assert.equal((await createHandler(backend)(request())).status, 503);
    assert.equal(backend.calls.some(c=>c[0]==='upload'), false);
  }
});

test('runtime service adapter uses bounded authenticated REST, fixed bucket and explicit no-upsert', async () => {
  const { createServiceAdapter } = await load(); assert.equal(typeof createServiceAdapter,'function');
  const calls = [];
  const adapter = createServiceAdapter({ url:'https://project.supabase.co', key:'TEST_ONLY_NOT_A_CREDENTIAL', fetchImpl: async (url, init) => { calls.push([url,init]); return new Response('{}', { status: 200 }); } });
  await adapter.rpc('guest_file_state', {p_file_id:fileId,p_upload_nonce:uploadNonce});
  await adapter.upload(manifest, pdf);
  await adapter.remove(manifest);
  assert.match(calls[0][0], /\/rest\/v1\/rpc\/guest_file_state$/);
  assert.match(calls[1][0], /\/storage\/v1\/object\/lesson-guest-files\//);
  assert.equal(calls[1][1].headers['x-upsert'], 'false');
  assert.equal(calls[1][1].redirect, 'error');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer TEST_ONLY_NOT_A_CREDENTIAL');
  await assert.rejects(() => adapter.upload({...manifest,bucket:'public'},pdf), /附件/);
  await assert.rejects(() => adapter.rpc('arbitrary_function',{}), /附件/);
  const blocked = createServiceAdapter({url:'https://project.supabase.co',key:'TEST',ioTimeoutMs:15,fetchImpl: async (_url, init) => new Promise((_resolve,reject) => init.signal.addEventListener('abort', () => reject(new Error('ABORT')))) });
  const start = Date.now(); await assert.rejects(() => blocked.rpc('guest_file_state',{}), /附件/); assert.ok(Date.now()-start<1000);
  const oversized = createServiceAdapter({url:'https://project.supabase.co',key:'TEST',fetchImpl: async () => new Response('x'.repeat(70000))});
  await assert.rejects(() => oversized.rpc('guest_file_state',{}), /附件/);
});

test('SQL statically preserves private metadata, manifest-bound proof and whole-manifest conservative reservations', () => {
  const fs = require('node:fs'); const sql = fs.readFileSync(path.resolve(__dirname,'../supabase/migrations/20261212220000_guest_private_attachments.sql'),'utf8');
  assert.match(sql,/guest_attachments_enabled boolean not null default false/);
  assert.match(sql,/guest_global_bytes bigint not null default 268435456/);
  assert.match(sql,/guest_daily_bytes bigint not null default 104857600/);
  assert.match(sql,/create table private\.guest_lesson_files/);
  assert.match(sql,/alter table private\.guest_lesson_files enable row level security/);
  assert.match(sql,/revoke all on private\.guest_lesson_files from public, anon, authenticated/);
  assert.match(sql,/'lesson-guest-files', 'lesson-guest-files', false, 20971520/);
  assert.doesNotMatch(sql,/create policy|lesson-source-files|update private\.public_submission_settings set enabled/);
  assert.match(sql,/create or replace function public\.prepare_public_lesson_files\(p_lesson jsonb,p_files jsonb,p_client_token text,p_honeypot text/);
  assert.match(sql,/jsonb_build_object\('lesson',v_row\.lesson,'files',v_manifest\)/);
  assert.match(sql,/create or replace function public\.authorize_public_lesson_files\(p_challenge_id uuid,p_client_token text,p_nonce text\)/);
  assert.match(sql,/perform private\.check_guest_quota\(v_bytes\)/);
  assert.match(sql,/reserved_bytes=size, reserved_at=now\(\), status='authorized'/);
  assert.match(sql,/if v_row\.files_authorized_at is not null then/);
  assert.match(sql,/not exists\(select 1 from private\.guest_lesson_files f where f\.challenge_id=c\.id\)/);
});

test('SQL service-only transitions fence stale callbacks, bound retries/leases/concurrency and guard publication', () => {
  const fs=require('node:fs'); const sql=fs.readFileSync(path.resolve(__dirname,'../supabase/migrations/20261212220000_guest_private_attachments.sql'),'utf8');
  for (const signature of ['guest_file_begin(uuid,text,text,integer)','guest_file_finish(uuid,uuid,bigint,text)','guest_file_state(uuid,uuid)','guest_file_fail(uuid,uuid)']) {
    assert.ok(sql.includes(`revoke all on function public.${signature} from public, anon, authenticated`), signature);
    assert.ok(sql.includes(`grant execute on function public.${signature} to service_role`), signature);
    assert.ok(!sql.includes(`grant execute on function public.${signature} to anon`));
  }
  assert.match(sql,/lease_until=now\(\)\+interval '120 seconds'/);
  assert.match(sql,/v_file\.attempts>=3/);
  assert.match(sql,/reserved_bytes=reserved_bytes\+size/);
  assert.match(sql,/v_settings\.guest_max_uploads/);
  assert.match(sql,/challenge_id=v_row\.id and status='uploading' and lease_until>now\(\)/);
  assert.match(sql,/upload_nonce is distinct from p_upload_nonce/);
  assert.match(sql,/p_sha256!~'\^\[a-f0-9\]\{64\}\$'/);
  assert.match(sql,/p_size<>v_file\.size/);
  const publish=sql.slice(sql.indexOf('create or replace function public.publish_public_lesson('));
  assert.match(publish,/v_uploaded<>v_row\.file_count or v_count<>v_row\.file_count/);
  assert.match(publish,/insert into public\.community_lessons\(id,title,category,lesson,file_count\)/);
  assert.ok(publish.indexOf('v_uploaded<>v_row.file_count')<publish.indexOf('insert into public.community_lessons'));
  assert.match(sql,/notify pgrst,'reload schema';\s*commit;\s*$/);
});

test('Dashboard-compatible Deno startup serves without import.meta.main and JWT verification is disabled only for this endpoint', async () => {
  const fs=require('node:fs');
  const config=fs.readFileSync(path.resolve(__dirname,'../supabase/config.toml'),'utf8');
  assert.match(config,/\[functions\.guest-lesson-files\]\s*verify_jwt\s*=\s*false/);
  let handler;
  globalThis.Deno={env:{get:n=>n==='SUPABASE_URL'?'https://project.supabase.co':'TEST_ONLY'},serve:h=>{handler=h;}};
  try { await import(require('node:url').pathToFileURL(modulePath).href+'?startup-test'); } finally { delete globalThis.Deno; }
  assert.equal(typeof handler,'function');
  assert.equal((await handler(new Request('https://example.test',{method:'OPTIONS'}))).status,204);
});

test('finalize receipts must match the exact authorized manifest', async () => {
  const { createHandler } = await load();
  const backend=io(); const base=backend.rpc;
  backend.rpc=async (name,args)=>name==='guest_file_finish'?{...receipt,size:13}:name==='guest_file_state'?{status:'uploaded',same_attempt:true,receipt:{...receipt,size:13}}:base(name,args);
  const result=await createHandler(backend)(request());
  assert.equal(result.status,503);
  assert.equal(backend.calls.some(c=>['remove','guest_file_fail'].includes(c[0])),false);
});

test('adapter timeout cancels a stalled response stream, not only response headers', async () => {
  const { createServiceAdapter } = await load(); let cancelled=false;
  const stalled=new ReadableStream({pull(){return new Promise(()=>{});},cancel(){cancelled=true;}});
  const adapter=createServiceAdapter({url:'https://project.supabase.co',key:'TEST',ioTimeoutMs:15,fetchImpl:async()=>new Response(stalled)});
  await assert.rejects(()=>adapter.rpc('guest_file_state',{}),/附件/);
  assert.equal(cancelled,true);
});

test('non-yielding tiny chunks cannot starve request or service body deadlines', async () => {
  const {createHandler,createServiceAdapter}=await load();
  function busyBody(tail) { let chunks=0; return new ReadableStream({pull(c){ if(chunks++<30000)c.enqueue(new Uint8Array(0)); else {c.enqueue(tail);c.close();}}}); }
  const result=await createHandler(io(),{bodyTimeoutMs:1})(request(busyBody(pdf)));
  assert.equal(result.status,408);
  const adapter=createServiceAdapter({url:'https://project.supabase.co',key:'TEST',ioTimeoutMs:1,fetchImpl:async()=>new Response(busyBody(Buffer.from('{}')))});
  await assert.rejects(()=>adapter.rpc('guest_file_state',{}),/附件/);
});

test('HTTP proof headers are mandatory before body or service I/O', async () => {
  const { createHandler } = await load();
  const backend = io();
  const result = await createHandler(backend)(new Request('https://example.test', { method: 'POST', body: pdf }));
  assert.equal(result.status, 400);
  assert.deepEqual(backend.calls, []);
  assert.match((await result.json()).error, /驗證/);
});
