/* Offline browser QA only. All external requests are fulfilled or blocked.
 * Requires Node with WebSocket and isolated Chrome CDP at :9334; no --publish mode.
 * Usage: node tests/guest_files_browser.cjs [http://127.0.0.1:8765/]
 */
const assert=require('node:assert/strict');
const base=process.argv[2]||'http://127.0.0.1:8765/';
assert.ok(['127.0.0.1','localhost'].includes(new URL(base).hostname),'Local preview only');
class CDP {
 constructor(ws){this.ws=ws;this.seq=0;this.pending=new Map();this.events=new Map();ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=this.pending.get(m.id);if(p){this.pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}}else this.events.get(m.method)?.(m.params)});}
 static async open(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})});return new CDP(ws)}
 call(method,params={}){return new Promise((resolve,reject)=>{const id=++this.seq,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout: '+method))},90000);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}))})}
 async ev(expression){const r=await this.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value}
 close(){this.ws.close()}
}
const mockSdk=`(()=>{
 const state=window.__mock={events:[],rows:[],files:[],uploadFailure:false,holdReadback:false};
 window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)));
 const id='d855ad14-8b49-4e89-952e-e52acc21412d';
 const client={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){},signInWithOAuth(){throw Error('Auth forbidden')}},
  async rpc(name,args){state.events.push(name);if(name.startsWith('prepare_')){state.lesson=args.p_lesson;state.files=args.p_files||[];return {data:{id,salt:'b'.repeat(64),payload_hash:'c'.repeat(64),difficulty:4,expires_at:new Date(Date.now()+600000).toISOString(),files:state.files}}}if(name==='authorize_public_lesson_files')return {data:true};if(name==='publish_public_lesson'){state.rows=[{id,lesson:state.lesson,file_count:state.files.length}];return {data:state.rows[0]}}throw Error('Unexpected RPC: '+name)},
  from(table){if(!['lesson_plans','community_lessons','lesson_admins'].includes(table))throw Error('Private metadata forbidden');const q={select:()=>q,order:()=>q,range:async()=>({data:state.rows}),eq:()=>q,async maybeSingle(){state.events.push('readback');if(state.holdReadback)await new Promise(resolve=>state.releaseReadback=resolve);return {data:state.rows[0]}},then(resolve,reject){return Promise.resolve({data:[]}).then(resolve,reject)}};return q}
 };
 window.supabase={createClient:()=>client};
 window.fetch=async(url,request)=>{
  if(url!=='https://offline.invalid/functions/v1/guest-lesson-files')throw Error('Unexpected fetch blocked: '+url);
  const slot=Number(request.headers['x-file-slot']),f=request.body;state.events.push('upload:'+slot);
  if(!(f instanceof File)||request.method!=='POST'||request.credentials!=='omit'||request.headers.Authorization||request.headers.authorization)throw Error('Unsafe upload');
  if(await f.text()!=='%PDF-1.4\\n%%EOF')throw Error('Not raw File bytes');
  if(state.uploadFailure)return {ok:false,json:async()=>({error:'mock quota'})};
  return {ok:true,json:async()=>({slot,name:f.name,mime:'application/pdf',size:f.size,stored:true,scan_status:'unscanned'})};
 };
})();`;
async function wait(c,expression){for(let i=0;i<400;i++){if(await c.ev(expression))return;await new Promise(r=>setTimeout(r,50))}throw Error('Wait failed: '+expression)}
(async()=>{
 const version=await (await fetch('http://127.0.0.1:9334/json/version')).json();const browser=await CDP.open(version.webSocketDebuggerUrl),contexts=[],pages=[],report=[];
 try{
  for(const enabled of [false,true]){
   const {browserContextId}=await browser.call('Target.createBrowserContext');contexts.push(browserContextId);
   const {targetId}=await browser.call('Target.createTarget',{url:'about:blank',browserContextId});
   const list=await (await fetch('http://127.0.0.1:9334/json/list')).json(),c=await CDP.open(list.find(x=>x.id===targetId).webSocketDebuggerUrl);pages.push(c);
   const blocked=[];
   c.events.set('Fetch.requestPaused',async({requestId,request})=>{
    try{
     if(request.url.includes('/@supabase/supabase-js'))return await c.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from(mockSdk).toString('base64')});
     if(request.url===new URL('supabase-config.js',base).href)return await c.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from(`window.PLAY_EVERYDAY_SUPABASE_CONFIG={url:'https://offline.invalid',publishableKey:'sb_publishable_mock',publicSubmissionsEnabled:true,submissionsEnabled:false,guestAttachmentsEnabled:${enabled}};`).toString('base64')});
     if(new URL(request.url).origin===new URL(base).origin&&request.method==='GET')return await c.call('Fetch.continueRequest',{requestId});
     blocked.push(request.url);await c.call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    }catch(error){console.error(error);process.exitCode=1}
   });
   await c.call('Page.enable');await c.call('Runtime.enable');await c.call('Network.enable');await c.call('Network.setCacheDisabled',{cacheDisabled:true});await c.call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
   await c.call('Page.navigate',{url:base});await wait(c,"document.readyState==='complete'&&typeof go==='function'&&!!window.__mock");
   assert.equal(await c.ev("document.getElementById('lesson-files').disabled"),!enabled);
   assert.equal(await c.ev("submissionsEnabled"),false);
   assert.equal(await c.ev("document.querySelector('#lesson-form button[type=submit]').disabled"),false);
   if(enabled){
    await c.ev(`(async()=>{go('create');const dt=new DataTransfer();window.__originalFiles=[0,1,2].map(i=>new File(['%PDF-1.4\\n%%EOF'],'私有測試教材很長的檔名-'+i+'.pdf',{type:'application/pdf'}));__originalFiles.forEach(f=>dt.items.add(f));document.getElementById('lesson-files').files=dt.files;document.getElementById('lesson-files').dispatchEvent(new Event('change'));})()`);
    await wait(c,'!fileValidationPending&&selectedUploads.length===3');
    assert.equal(await c.ev('selectedUploads.every((f,i)=>f===__originalFiles[i])'),true);
    await c.ev("document.getElementById('f-title').value='私有附件離線測試';document.getElementById('f-category').value='懷舊活動';document.getElementById('f-goal').value='離線確認';document.getElementById('f-main').value='使用合成測試檔';document.getElementById('public-publish-consent').checked=true");
    await c.ev("submitPublicLesson(document.getElementById('lesson-form'))");assert.equal(await c.ev('__mock.events.length'),0,'Consent must precede RPC');
    for(const width of [1366,390,320]){await c.call('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:false});assert.equal(await c.ev('document.documentElement.scrollWidth<=innerWidth'),true,'Mobile overflow at '+width+': '+JSON.stringify(await c.ev("[...document.querySelectorAll('body *')].map(e=>({tag:e.tagName,id:e.id,cls:e.className,right:e.getBoundingClientRect().right,width:e.getBoundingClientRect().width})).filter(e=>e.right>innerWidth+1).slice(-12)")))}
    await c.ev("__mock.uploadFailure=true;document.getElementById('guest-files-consent').checked=true;submitPublicLesson(document.getElementById('lesson-form'))");
    assert.equal(await c.ev("document.getElementById('public-submit-status').dataset.state"),'error');
    assert.equal(await c.ev('selectedUploads.every((f,i)=>f===__originalFiles[i])'),true);
    assert.equal(await c.ev("document.getElementById('f-title').value"),'私有附件離線測試');
    assert.equal(await c.ev("__mock.events.includes('publish_public_lesson')"),false);
    await c.ev("__mock.uploadFailure=false;__mock.holdReadback=true;window.__pendingSubmit=submitPublicLesson(document.getElementById('lesson-form'));void 0");
    await wait(c,"typeof __mock.releaseReadback==='function'");
    assert.equal(await c.ev('selectedUploads.length'),3,'Do not clear before public readback');
    await c.ev("submitPublicLesson(document.getElementById('lesson-form'))");
    assert.equal(await c.ev("__mock.events.filter(x=>x==='prepare_public_lesson_files').length"),2,'One failed attempt plus one pending attempt');
    await c.ev('__mock.releaseReadback();__pendingSubmit');await wait(c,'selectedUploads.length===0');
    const result=await c.ev("({state:document.getElementById('public-submit-status').dataset.state,count:lessons.find(x=>x.id===__mock.rows[0].id).fileCount,detail:document.getElementById('detail-attachments').textContent,events:__mock.events,errors:__errors,title:document.getElementById('f-title').value})");
    assert.equal(result.state,'success');assert.equal(result.count,3);assert.equal(result.title,'');assert.match(result.detail,/私有.*3/s);assert.match(result.detail,/未掃描/);assert.doesNotMatch(result.detail,/私有測試教材|https:/);assert.deepEqual(result.errors,[]);
    assert.deepEqual(result.events.slice(-7),['prepare_public_lesson_files','authorize_public_lesson_files','upload:0','upload:1','upload:2','publish_public_lesson','readback']);
    await c.ev("go('manual');go('home');searchFromHome('節慶','')");assert.equal(await c.ev("document.getElementById('view-library').classList.contains('active')&&document.getElementById('search').value==='節慶'"),true);
    report.push({enabled,...result,blockedExternalRequests:blocked.length});
   }else report.push({enabled,uploadDisabled:true,legacyWritesDisabled:true});
  }
  console.log(JSON.stringify({preview:base,mode:'offline mocks only; no database/storage writes',cases:report},null,2));
 }finally{for(const c of pages)c.close();for(const browserContextId of contexts)await browser.call('Target.disposeBrowserContext',{browserContextId});browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
