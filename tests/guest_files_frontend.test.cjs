const {test}=require('node:test');
const assert=require('node:assert/strict');
const {File}=require('node:buffer');
const api=require('../public-submission.js');
const file=(name='活動.pdf',type='application/pdf',body='%PDF-1.4\n%%EOF')=>new File([body],name,{type});
const valid=()=>({title:'懷舊分享活動',category:'懷舊活動',goal:'自由分享',main_steps:'邀請分享'});
const token='a'.repeat(64),id='d855ad14-8b49-4e89-952e-e52acc21412d';
const endpoint='https://example.invalid/functions/v1/guest-lesson-files';
function fixture({rpcHook,readback}={}){
 const events=[],row={id,lesson:valid(),file_count:2},challenge={id,files:[]};
 const client={
  rpc:async(name,args)=>{events.push([name,args]);return rpcHook?rpcHook(name,args):{data:name.startsWith('prepare_')?challenge:row}},
  from(table){
   assert.equal(table,'community_lessons');
   return {select(fields){
    assert.equal(fields,'*');
    return {eq(key,value){
     assert.equal(key,'id');assert.equal(value,id);
     return {maybeSingle:async()=>{events.push(['readback',value]);return readback||{data:row}}};
    }};
   }};
  }
 };
 return {client,events,row,challenge};
}

test('zero files retain original RPC names and exact parameter shape without endpoint options',async()=>{
 for(const options of [{},{files:[]}]){
  const {client,events,row}=fixture();
  const result=await api.createPublisher(client,{solve:async()=>{events.push(['proof']);return 'nonce'}}).publish(valid(),{clientToken:token,honeypot:'',...options});
  assert.equal(result,row);
  assert.deepEqual(events.map(e=>e[0]),['prepare_public_lesson','proof','publish_public_lesson','readback']);
  assert.deepEqual(events[0][1],{p_lesson:api.validatePayload(valid()),p_client_token:token,p_honeypot:''});
  assert.deepEqual(events[2][1],{p_challenge_id:id,p_client_token:token,p_nonce:'nonce'});
 }
});

test('private files require prepare-files → proof → authorize → raw sequential uploads → publish → exact public readback',async()=>{
 const {client,events,row,challenge}=fixture(),files=[file(),file('圖片.png','image/png','png')],progress=[];
 challenge.files=api.buildFileManifest(files);
 const publisher=api.createPublisher(client,{endpoint,apiKey:'sb_publishable_test',solve:async value=>{assert.equal(value,challenge);events.push(['proof']);return 'nonce'},uploadFile:async(url,request)=>{
  const slot=Number(request.headers['x-file-slot']);events.push(['upload',slot]);
  assert.equal(url,endpoint);assert.equal(request.method,'POST');assert.equal(request.body,files[slot]);
  assert.deepEqual(request.headers,{apikey:'sb_publishable_test','Content-Type':files[slot].type,'x-lesson-challenge':id,'x-lesson-token':token,'x-lesson-proof':'nonce','x-file-slot':String(slot)});
  return {ok:true,json:async()=>({slot,name:files[slot].name,mime:files[slot].type,size:files[slot].size,stored:true,scan_status:'unscanned'})};
 }});
 assert.equal(await publisher.publish(valid(),{clientToken:token,files,onProgress:(text,state)=>progress.push([text,state])}),row);
 assert.deepEqual(events.map(e=>e[0]),['prepare_public_lesson_files','proof','authorize_public_lesson_files','upload','upload','publish_public_lesson','readback']);
 assert.deepEqual(events[0][1],{p_lesson:api.validatePayload(valid()),p_files:api.buildFileManifest(files),p_client_token:token,p_honeypot:''});
 assert.deepEqual(events[2][1],{p_challenge_id:id,p_client_token:token,p_nonce:'nonce'});
 assert.deepEqual(events.filter(e=>e[0]==='upload').map(e=>e[1]),[0,1]);
 assert.deepEqual(progress.filter(e=>e[1]).map(e=>e[1]),[{slot:0,state:'uploading'},{slot:0,state:'stored'},{slot:1,state:'uploading'},{slot:1,state:'stored'}]);
});

test('upload failures and invalid receipts prevent publication and keep original File references for retry',async()=>{
 for(const failure of ['network','http','not-stored','wrong-slot','wrong-name','wrong-mime','wrong-size','scanned','json']){
  const {client,events}=fixture(),original=file(),files=Object.freeze([original]),states=[];
  const publisher=api.createPublisher(client,{endpoint,apiKey:'sb_publishable_test',solve:async()=> 'nonce',uploadFile:async()=>{
   if(failure==='network')throw Error('連線中斷');
   const receipt={slot:0,name:original.name,mime:original.type,size:original.size,stored:true,scan_status:'unscanned'};
   if(failure==='not-stored')receipt.stored=false;
   if(failure==='wrong-slot')receipt.slot=1;
   if(failure==='wrong-name')receipt.name='別的.pdf';
   if(failure==='wrong-mime')receipt.mime='image/png';
   if(failure==='wrong-size')receipt.size++;
   if(failure==='scanned')receipt.scan_status='clean';
   return {ok:failure!=='http',json:async()=>{if(failure==='json')throw Error('bad JSON');return receipt}};
  }});
  await assert.rejects(()=>publisher.publish(valid(),{clientToken:token,files,onProgress:(text,state)=>{if(state)states.push(state)}}),undefined,failure);
  assert.equal(files[0],original);assert.equal(await original.text(),'%PDF-1.4\n%%EOF');
  assert.ok(!events.some(e=>['publish_public_lesson','readback'].includes(e[0])),failure);
  assert.deepEqual(states,[{slot:0,state:'uploading'},{slot:0,state:'failed'}],failure);
  await assert.rejects(()=>publisher.publish(valid(),{clientToken:token,files}),error=>!/正在送出/.test(error.message));
 }
});

test('attachment duplicate submit is rejected while upload awaits and guard releases on success',async()=>{
 const {client,events}=fixture(),original=file();let release,entered;
 const held=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 const publisher=api.createPublisher(client,{endpoint,apiKey:'sb_publishable_test',solve:async()=> 'nonce',uploadFile:async()=>{entered();await held;return {ok:true,json:async()=>({slot:0,name:original.name,mime:original.type,size:original.size,stored:true,scan_status:'unscanned'})}}});
 const first=publisher.publish(valid(),{clientToken:token,files:[original]});await started;
 await assert.rejects(()=>publisher.publish(valid(),{clientToken:token,files:[original]}),/正在送出/);
 assert.equal(events.filter(e=>e[0]==='prepare_public_lesson_files').length,1);
 release();assert.equal((await first).id,id);
 assert.equal((await publisher.publish(valid(),{clientToken:token})).id,id);
});

const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const html=readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
function between(start,end){const a=html.indexOf(start),b=html.indexOf(end,a);assert.ok(a>=0&&b>a,start);return html.slice(a,b)}
function line(name){const text=html.split(/\r?\n/).find(x=>x.startsWith(`function ${name}(`));assert.ok(text,name);return text}
function uiHarness({enabled=true,publish}={}){
 const nodes=new Map(),controls=[],events=[];
 function node(id){
  if(!nodes.has(id))nodes.set(id,{id,disabled:false,required:false,checked:false,value:'',textContent:'',innerHTML:'',dataset:{},classList:{add(){},remove(){},toggle(){}},removeAttribute(key){if(key==='data-lesson-id')delete this.dataset.lessonId},querySelector:selector=>node(id+selector),querySelectorAll:()=>[],closest:()=>node('attachment-section'),handlers:{},addEventListener(event,handler){this.handlers[event]=handler},focus(){}});
  return nodes.get(id);
 }
 const fields={title:'懷舊分享活動',category:'懷舊活動',goal:'自由分享',main:'邀請分享'};
 const form={checkValidity:()=>true,reportValidity(){},querySelectorAll:()=>controls,reset(){events.push('reset');node('public-publish-consent').checked=false;node('guest-files-consent').checked=false;ctx.selectedUploads=[];}};
 const document={getElementById:node,querySelector:node,querySelectorAll:()=>[]};
 class FormData {constructor(){}get(key){return fields[key]||''}}
 const ctx=vm.createContext({document,window:{PublicLessonSubmission:{getClientToken:()=>token}},FormData,
  publicSubmissionsEnabled:true,guestAttachmentsEnabled:enabled,submissionsEnabled:false,guestPublishing:false,fileValidationPending:false,
  guestPublisher:{publish:async(...args)=>{events.push(['publish',...args]);return publish?publish(...args):{id,lesson:valid(),file_count:1}}},
  selectedUploads:[],lessonFileInput:node('lesson-files'),uploadDrop:node('upload-drop'),lessons:[],
  loadSharedLessons:async()=>{},renderHome(){},renderLibrary(){},showDetail:()=>events.push('detail'),toast(){},
 });
 vm.runInContext([line('rowToLesson'),line('esc'),line('minutesValue'),between('function refreshPublicSubmissionUi(){','async function submitPublicLesson('),between('async function submitPublicLesson(','refreshPublicSubmissionUi();')].join('\n'),ctx);
 node('public-publish-consent').checked=true;
 return {ctx,node,form,events,fields,controls,run:code=>vm.runInContext(code,ctx)};
}

test('fallback attachment copy never promises uploader download access or requires all file handling to log in',()=>{
 assert.equal(/只有投稿者與管理者可查看|需登入後提交；/.test(html),false,'舊文案仍宣稱投稿者可取回附件或所有投稿須登入');
 assert.match(html,/id="guest-files-consent"/);
 assert.match(html,/人工掃毒/);
});

test('verified guest attachment release enables only its independent flag, never legacy Auth writes',()=>{
 const config=readFileSync(require('node:path').join(__dirname,'../supabase-config.js'),'utf8'),context={window:{}};
 // Real catalog, private Storage, anonymous denial and browser UI gates are recorded in docs/免登入私有附件_雲端驗證.md.
 vm.runInNewContext(config,context);assert.equal(context.window.PLAY_EVERYDAY_SUPABASE_CONFIG.guestAttachmentsEnabled,true);
 assert.equal(context.window.PLAY_EVERYDAY_SUPABASE_CONFIG.submissionsEnabled,false);
 assert.equal(context.window.PLAY_EVERYDAY_SUPABASE_CONFIG.publicSubmissionsEnabled,true);
 for(const enabled of [false,true]){
  const app=uiHarness({enabled});app.run('refreshPublicSubmissionUi()');
  assert.equal(app.node('lesson-files').disabled,!enabled);
  assert.equal(app.node('guest-files-consent').required,false,'File consent only required when files selected');
  assert.match(app.node('attachment-section.upload-note').textContent,enabled?/未掃描/:/尚未開放|不會上傳/);
 }
});

test('production form requires separate private-unscanned consent and passes File objects only after consent',async()=>{
 const app=uiHarness(),original=file();app.ctx.selectedUploads=[original];
 app.ctx.form=app.form;await app.run('submitPublicLesson(form)');
 assert.equal(app.events.length,0);assert.match(app.node('public-submit-status').textContent,/未掃描|同意/);
 app.node('guest-files-consent').checked=true;
 await app.run('submitPublicLesson(form)');
 const call=app.events.find(Array.isArray);assert.equal(call[2].files[0],original);
 assert.ok(app.events.indexOf('reset')>app.events.indexOf(call));
 assert.equal(app.ctx.lessons[0].fileCount,1);
});

test('production form preserves draft and Files during failure and guards duplicate submissions through readback',async()=>{
 let release,started;const pending=new Promise(resolve=>release=resolve),entered=new Promise(resolve=>started=resolve);
 const app=uiHarness({publish:async()=>{started();await pending;throw Error('附件儲存失敗')}}),original=file();
 app.ctx.selectedUploads=[original];app.ctx.form=app.form;app.node('guest-files-consent').checked=true;
 const first=app.run('submitPublicLesson(form)');await entered;
 await app.run('submitPublicLesson(form)');assert.equal(app.events.filter(Array.isArray).length,1);
 release();await first;
 assert.ok(!app.events.includes('reset'));assert.equal(app.ctx.selectedUploads[0],original);assert.equal(app.fields.title,'懷舊分享活動');
 assert.equal(app.node('public-submit-status').dataset.state,'error');assert.equal(app.ctx.guestPublishing,false);
});

function selectionHarness(){
 const app=uiHarness();Object.assign(app.ctx,{filePreviewUrls:[],fileValidationGeneration:0,URL:{revokeObjectURL(){},createObjectURL:()=> 'blob:local-only'},TextDecoder,DataView,Uint8Array,
  DataTransfer:class {constructor(){this.files=[];this.items={add:f=>this.files.push(f)}}}});
 vm.runInContext(between('const allowedUploadTypes=','const lessonFileInput='),app.ctx);
 return app;
}

test('production selection enforces three files, rejects empty/spoofed content, and keeps previous selection on over-limit batch',async()=>{
 const app=selectionHarness(),original=file();app.ctx.files=[original];await app.run('renderSelectedFiles(files)');
 assert.equal(app.ctx.selectedUploads[0],original);
 assert.match(app.node('selected-files').innerHTML,/data-file-status="0"/);
 assert.doesNotMatch(app.node('upload-status').textContent,/登入後/);
 app.ctx.files=[file(),file(),file(),file()];await app.run('renderSelectedFiles(files)');
 assert.equal(app.ctx.selectedUploads.length,1);assert.equal(app.ctx.selectedUploads[0],original);
 assert.match(app.node('upload-status').textContent,/3/);
 app.ctx.files=[file('空.pdf','application/pdf',''),file('偽裝.pdf','application/pdf','not PDF')];await app.run('renderSelectedFiles(files)');
 assert.equal(app.ctx.selectedUploads.length,0);assert.match(app.node('upload-status').textContent,/略過|格式/);
});

test('selection validation cannot race submission and retains actual Files when publication fails',async()=>{
 const app=selectionHarness();let release,entered;
 const pending=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 app.ctx.original=file();app.ctx.validateContent=async()=>{entered();await pending;return true};
 app.run('isValidUploadContent=validateContent');
 const selection=app.run('renderSelectedFiles([original])');await started;
 assert.equal(app.ctx.fileValidationPending,true);app.ctx.form=app.form;
 await app.run('submitPublicLesson(form)');assert.equal(app.events.length,0);
 release();await selection;assert.equal(app.ctx.fileValidationPending,false);
 assert.equal(app.ctx.selectedUploads[0],app.ctx.original);
});

test('production drop and picker use independent attachment flag and cannot change or reset files while publishing',async()=>{
 const app=selectionHarness();app.ctx.setTimeout=fn=>fn();
 vm.runInContext(between('const lessonFileInput=','let guestPublishing='),app.ctx);
 app.run('refreshPublicSubmissionUi()');
 let selected;
 app.ctx.capture=async files=>selected=Array.from(files);app.run('renderSelectedFiles=capture');
 const original=file(),event={preventDefault(){},dataTransfer:{files:[original]}};
 await app.node('upload-drop').handlers.drop(event);
 assert.equal(selected?.[0],original,'Guest drop must not depend on legacy submissionsEnabled');
 selected=null;app.ctx.guestPublishing=true;
 await app.node('upload-drop').handlers.drop(event);assert.equal(selected,null);
 app.node('lesson-files').files=[original];await app.node('lesson-files').handlers.change();assert.equal(selected,null);
 let prevented=false;app.node('lesson-form').handlers.reset({preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(selected,null);
});

test('guest lesson detail exposes count and private-unscanned boundary only, never fetches private metadata even for legacy admin',async()=>{
 const app=uiHarness();let privateReads=0;
 Object.assign(app.ctx,{currentSession:{user:{id:'admin'}},isLessonAdmin:true,supabaseClient:{from(){privateReads++;return {select:()=>({eq:async()=>({data:[]})})}}},go(){},statusTag:()=>'',
  lessons:[{id,guest:true,fileCount:2,title:'公開文字',category:'懷舊活動',name:'SECRET.pdf',object_path:'private/secret',signedUrl:'https://secret.invalid'}]});
 vm.runInContext(between('function showDetail(','function esc('),app.ctx);
 app.run(`showDetail('${id}')`);await Promise.resolve();
 const detail=app.node('detail-attachments').innerHTML;
 assert.match(detail,/2/);assert.match(detail,/私有/);assert.match(detail,/未掃描/);assert.match(detail,/Supabase/);
 assert.doesNotMatch(detail,/SECRET|secret|href|下載原始檔|投稿者可/);assert.equal(privateReads,0);
});

test('cancellation after an uploaded receipt prevents publication and retains the File',async()=>{
 const {client,events}=fixture(),controller=new AbortController(),original=file();
 const publisher=api.createPublisher(client,{endpoint,apiKey:'sb_publishable_test',solve:async()=> 'nonce',uploadFile:async()=>{controller.abort();return {ok:true,json:async()=>({slot:0,name:original.name,mime:original.type,size:original.size,stored:true,scan_status:'unscanned'})}}});
 await assert.rejects(()=>publisher.publish(valid(),{clientToken:token,files:[original],signal:controller.signal}),/取消/);
 assert.ok(!events.some(e=>e[0]==='publish_public_lesson'));
});

test('default browser upload transport sends raw File with credentials omitted and no Auth headers',async()=>{
 const requests=[],context={TextEncoder,AbortSignal,fetch:async(url,options)=>{
  requests.push([url,options]);const f=options.body;
  return {ok:true,json:async()=>({slot:0,name:f.name,mime:f.type,size:f.size,stored:true,scan_status:'unscanned'})};
 }};
 vm.runInNewContext(readFileSync(require('node:path').join(__dirname,'../public-submission.js'),'utf8'),context);
 const {client}=fixture(),original=file();
 await context.PublicLessonSubmission.createPublisher(client,{endpoint,apiKey:'sb_publishable_test',solve:async()=> 'nonce'}).publish(valid(),{clientToken:token,files:[original]});
 assert.equal(requests.length,1);assert.equal(requests[0][1].body,original);
 assert.equal(requests[0][1].credentials,'omit');assert.equal(requests[0][1].redirect,'error');
 assert.ok(!Object.keys(requests[0][1].headers).some(k=>k.toLowerCase()==='authorization'));
});

test('backend prepare or authorization failures never start uploads and dropped publication response recovers only via exact public id',async()=>{
 for(const stage of ['prepare_public_lesson_files','authorize_public_lesson_files']){
  let uploads=0;const {client,events}=fixture({rpcHook:name=>name===stage?{error:{message:'附件額度不足'}}:{data:{id}}});
  const publisher=api.createPublisher(client,{endpoint,apiKey:'sb_publishable_test',solve:async()=> 'nonce',uploadFile:async()=>{uploads++}});
  await assert.rejects(()=>publisher.publish(valid(),{clientToken:token,files:[file()]}),/額度/);
  assert.equal(uploads,0);assert.ok(!events.some(e=>e[0]==='publish_public_lesson'));
 }
 for(const readback of [{data:{id,lesson:valid(),file_count:0}},{data:{id:'not-the-challenge'}},{error:{message:'連線中斷'}}]){
  const {client}=fixture({rpcHook:name=>{if(name==='publish_public_lesson')throw Error('回應遺失');return {data:{id}}},readback});
  const call=api.createPublisher(client,{solve:async()=> 'nonce'}).publish(valid(),{clientToken:token});
  if(readback.data?.id===id)assert.equal((await call).id,id);else await assert.rejects(()=>call,/回應遺失|確認/);
 }
});

test('file manifest preserves slot order and validates format, count and nonempty ≤20 MiB bounds without altering Files',()=>{
 const files=[file(),file('照片.JPG','image/jpeg','jpeg'),file('教材.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document','zip')];
 const before=[...files];
 assert.deepEqual(api.buildFileManifest(files),files.map(f=>({name:f.name,mime:f.type,size:f.size})));
 assert.deepEqual(api.buildFileManifest([]),[]);
 assert.deepEqual(files,before);files.forEach((f,i)=>assert.equal(f,before[i]));
 assert.deepEqual(api.buildFileManifest([file('教材.doc','', 'ole')]),[{name:'教材.doc',mime:'application/msword',size:3}]);
 assert.throws(()=>api.buildFileManifest([...files,file()]),/3/);
 assert.throws(()=>api.buildFileManifest([file('空白.pdf','application/pdf','')]),/20 MiB/);
 assert.throws(()=>api.buildFileManifest([file('錯誤.pdf','image/png')]),/格式/);
 assert.throws(()=>api.buildFileManifest([file('原型.constructor','')]),/格式/);
 assert.throws(()=>api.buildFileManifest([file('執行.exe','application/pdf')]),/格式/);
 const maximum=file('最大.pdf','application/pdf',new Uint8Array(20*1024*1024));
 assert.equal(api.buildFileManifest([maximum])[0].size,20*1024*1024);
 assert.throws(()=>api.buildFileManifest([file('超大.pdf','application/pdf',new Uint8Array(20*1024*1024+1))]),/20 MiB/);
 assert.throws(()=>api.buildFileManifest('not files'),/附件/);
});
