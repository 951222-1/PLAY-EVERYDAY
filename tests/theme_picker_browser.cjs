/* Local-only theme selector QA. External requests are mocked or blocked.
 * Node + isolated Chrome CDP :9334. No database/Storage writes or real AI calls.
 */
const assert=require('node:assert/strict');
const {mkdirSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const base=process.argv[2]||'http://127.0.0.1:8765/';
const out=process.argv[3];
assert.ok(['127.0.0.1','localhost'].includes(new URL(base).hostname),'Local preview only');
if(out)mkdirSync(out,{recursive:true});
class CDP{
 constructor(ws){this.ws=ws;this.seq=0;this.pending=new Map();this.events=new Map();ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=this.pending.get(m.id);if(p){this.pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}}else this.events.get(m.method)?.(m.params)});}
 static async open(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})});return new CDP(ws)}
 call(method,params={}){return new Promise((resolve,reject)=>{const id=++this.seq,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout: '+method))},90000);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}))})}
 async ev(expression){const r=await this.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value}
 close(){this.ws.close()}
}
const mockSdk=`(()=>{
 const state=window.__mock={events:[],rows:[],failNext:false};
 window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)));
 const id='3b0a9023-0872-42f9-9b4a-4703821fb45a';
 const client={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}},
 async rpc(name,args){state.events.push(name);if(state.failNext){state.failNext=false;return {error:{message:'offline controlled failure'}}}if(name==='prepare_public_lesson'){state.lesson=args.p_lesson;state.rows=[];return {data:{id,salt:'b'.repeat(64),payload_hash:'c'.repeat(64),difficulty:4,expires_at:new Date(Date.now()+600000).toISOString()}}}if(name==='publish_public_lesson'){state.rows=[{id,lesson:state.lesson,file_count:0}];return {data:state.rows[0]}}throw Error('Unexpected RPC blocked: '+name)},
 from(table){if(!['lesson_plans','community_lessons','lesson_admins'].includes(table))throw Error('Private data blocked');const q={select:()=>q,order:()=>q,range:async()=>({data:state.rows}),eq:()=>q,maybeSingle:async()=>({data:state.rows[0]||null}),then(resolve,reject){return Promise.resolve({data:[]}).then(resolve,reject)}};return q}};
 window.supabase={createClient:()=>client};
 window.fetch=async()=>{throw Error('Unexpected fetch blocked')};
})();`;
async function wait(c,expression){for(let i=0;i<400;i++){if(await c.ev(expression))return;await new Promise(r=>setTimeout(r,50))}throw Error('Wait failed: '+expression)}
(async()=>{
 const version=await(await fetch('http://127.0.0.1:9334/json/version')).json(),browser=await CDP.open(version.webSocketDebuggerUrl);
 let context,c;
 const report={url:base,mode:'offline mocks only; no database/storage writes',blockedExternalRequests:0};
 try{
  context=(await browser.call('Target.createBrowserContext')).browserContextId;
  const {targetId}=await browser.call('Target.createTarget',{url:'about:blank',browserContextId:context});
  const tabs=await(await fetch('http://127.0.0.1:9334/json/list')).json();c=await CDP.open(tabs.find(x=>x.id===targetId).webSocketDebuggerUrl);
  c.events.set('Fetch.requestPaused',async({requestId,request})=>{
   try{
    if(request.url.includes('/@supabase/supabase-js'))return await c.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from(mockSdk).toString('base64')});
    if(request.url===new URL('supabase-config.js',base).href)return await c.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from("window.PLAY_EVERYDAY_SUPABASE_CONFIG={url:'https://offline.invalid',publishableKey:'sb_publishable_mock',publicSubmissionsEnabled:true,submissionsEnabled:false,guestAttachmentsEnabled:true};").toString('base64')});
    if(new URL(request.url).origin===new URL(base).origin&&request.method==='GET')return await c.call('Fetch.continueRequest',{requestId});
    report.blockedExternalRequests++;await c.call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
   }catch(error){console.error(error);process.exitCode=1}
  });
  await c.call('Page.enable');await c.call('Runtime.enable');await c.call('Network.enable');await c.call('Network.setCacheDisabled',{cacheDisabled:true});await c.call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
  await c.call('Page.navigate',{url:base});await wait(c,"document.readyState==='complete'&&typeof syncThemePicker==='function'&&!!window.__mock");
  await c.ev("go('create');window.__acceptAiReplacement=()=>{if(document.getElementById('ai-replace-dialog').open)document.getElementById('ai-replace-apply').click()}");
  report.catalog=await c.ev("[...document.querySelectorAll('#f-theme-preset optgroup')].map(g=>({group:g.label,options:[...g.children].map(o=>o.value)}))");
  assert.equal(report.catalog.length,4);assert.equal(report.catalog.flatMap(g=>g.options).length,26);
  report.presetCases=[];
  for(const theme of ['春節','聖誕節','母親節','懷舊生活']){
   const r=await c.ev(`(()=>{const s=document.getElementById('f-theme-preset');s.value=${JSON.stringify(theme)};s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-ai-field="title"]').click();__acceptAiReplacement();document.getElementById('f-category').value='懷舊活動';document.getElementById('f-time').value='40';document.getElementById('f-target').value='依意願分享的長者';document.getElementById('f-goal').value='自由分享主題經驗';document.getElementById('f-goal').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-ai-field="warm"]').click();__acceptAiReplacement();const f=new FormData(document.getElementById('lesson-form'));return {theme:f.get('theme'),unique:f.getAll('theme').length===1,hidden:document.getElementById('theme-custom-field').classList.contains('hide'),title:document.getElementById('f-title').value,warm:document.getElementById('f-warm').value}})()`);
   assert.equal(r.theme,theme);assert.equal(r.unique,true);assert.equal(r.hidden,true);assert.ok(r.title.includes(theme)&&r.warm.includes(theme));report.presetCases.push({theme,formData:true,aiDraft:true});
  }
  await c.ev("document.getElementById('f-theme-preset').value='';document.getElementById('f-theme-preset').dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('f-theme-preset').focus()");
  for(const type of ['keyDown','keyUp'])await c.call('Input.dispatchKeyEvent',{type,key:'End',code:'End',windowsVirtualKeyCode:35});
  assert.equal(await c.ev("document.getElementById('f-theme-preset').value"),'__custom__');
  assert.equal(await c.ev("document.getElementById('f-theme').checkValidity()"),false);
  for(const type of ['keyDown','keyUp'])await c.call('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await c.ev('document.activeElement.id'),'f-theme');
  await c.call('Input.insertText',{text:'港邊的童年故事'});
  assert.equal(await c.ev("new FormData(document.getElementById('lesson-form')).get('theme')"),'港邊的童年故事');
  await c.ev("document.querySelector('[data-ai-field=title]').click();__acceptAiReplacement()");assert.ok((await c.ev("document.getElementById('f-title').value")).includes('港邊的童年故事'));
  report.keyboard={nativeEndSelectsOther:true,tabReachesCustom:true,typedThemeInFormData:true};
  const toggled=await c.ev("(()=>{const s=document.getElementById('f-theme-preset');s.value='端午節';s.dispatchEvent(new Event('change',{bubbles:true}));s.value='__custom__';s.dispatchEvent(new Event('change',{bubbles:true}));return document.getElementById('f-theme').value})()");assert.equal(toggled,'港邊的童年故事');
  await c.ev("guestPublishing=true;document.getElementById('public-submit-status').dataset.state='busy';document.getElementById('lesson-form').reset();guestPublishing=false");
  await new Promise(r=>setTimeout(r,30));assert.equal(await c.ev("document.getElementById('f-theme').value"),'港邊的童年故事');
  report.canceledResetPreservesTheme=true;
  for(const theme of ['中秋節','以前保存的廟口故事']){
   await c.ev(`sessionStorage.setItem('playeveryday-pending-draft',JSON.stringify({fields:{theme:${JSON.stringify(theme)},title:'原有教案'},hadFiles:false}));restoreFormDraft()`);
   assert.equal(await c.ev("document.getElementById('f-theme').value"),theme);
   assert.equal(await c.ev("document.getElementById('f-theme-preset').value"),theme==='中秋節'?theme:'__custom__');
  }
  report.legacyDraftRestore=true;
  await c.ev("document.getElementById('lesson-form').reset()");await wait(c,"document.getElementById('f-theme-preset').value===''&&document.getElementById('theme-custom-field').classList.contains('hide')");
  await c.ev("document.getElementById('f-theme-preset').value='__custom__';document.getElementById('f-theme-preset').dispatchEvent(new Event('change',{bubbles:true}))");
  assert.equal(await c.ev("document.getElementById('f-theme').value"),'');report.resetClearsDraft=true;
  await c.ev(`window.__nativeThemeSubmits=0;document.getElementById('lesson-form').addEventListener('submit',()=>__nativeThemeSubmits++);window.__fillThemeValidationForm=()=>{go('create');document.getElementById('f-title').value='離線原生驗證';document.getElementById('f-category').value='懷舊活動';document.getElementById('f-goal').value='確認自訂主題驗證';document.getElementById('f-main').value='僅使用合成資料';document.getElementById('public-publish-consent').checked=true};`);
  report.whitespaceValidation=[];
  for(const text of ['   ','\u3000\u3000',' \t\u3000 ']){
   const before=await c.ev(`(()=>{__fillThemeValidationForm();const s=document.getElementById('f-theme-preset'),f=document.getElementById('f-theme'),form=document.getElementById('lesson-form');s.value='__custom__';s.dispatchEvent(new Event('change',{bubbles:true}));f.value=${JSON.stringify(text)};f.dispatchEvent(new Event('input',{bubbles:true}));const result={inputValid:f.checkValidity(),formValid:form.checkValidity(),rpcCount:__mock.events.length,submitCount:__nativeThemeSubmits};form.querySelector('button[type=submit]').click();return result})()`);
   await wait(c,'!guestPublishing');
   const after=await c.ev('({rpcCount:__mock.events.length,submitCount:__nativeThemeSubmits})');
   report.whitespaceValidation.push({text,inputValid:before.inputValid,formValid:before.formValid,rpcDelta:after.rpcCount-before.rpcCount,submitDelta:after.submitCount-before.submitCount});
  }
  assert.deepEqual(report.whitespaceValidation,['   ','\u3000\u3000',' \t\u3000 '].map(text=>({text,inputValid:false,formValid:false,rpcDelta:0,submitDelta:0})),'Whitespace-only custom themes must fail native input/form validation before submit or any mock RPC');
  for(const nonblank of [' \u3000港邊的童年故事\u3000 ','\u2028港邊故事\u2029']){
   const kept=await c.ev(`(()=>{const s=document.getElementById('f-theme-preset'),f=document.getElementById('f-theme');f.value=${JSON.stringify(nonblank)};f.dispatchEvent(new Event('input',{bubbles:true}));s.value='中秋節';s.dispatchEvent(new Event('change',{bubbles:true}));s.value='__custom__';s.dispatchEvent(new Event('change',{bubbles:true}));return {value:f.value,data:new FormData(document.getElementById('lesson-form')).get('theme'),inputValid:f.checkValidity(),formValid:document.getElementById('lesson-form').checkValidity()}})()`);
   assert.deepEqual(kept,{value:nonblank,data:nonblank,inputValid:true,formValid:true});
  }
  report.nonblankCustomPreserved=true;
  report.validationRecovery=[];
  for(const choice of ['中秋節','']){
   const before=await c.ev(`(()=>{__fillThemeValidationForm();const s=document.getElementById('f-theme-preset'),f=document.getElementById('f-theme'),form=document.getElementById('lesson-form');s.value='__custom__';s.dispatchEvent(new Event('change',{bubbles:true}));f.value=' \u3000 ';f.dispatchEvent(new Event('input',{bubbles:true}));const wasInvalid=!f.checkValidity();s.value=${JSON.stringify(choice)};s.dispatchEvent(new Event('change',{bubbles:true}));const result={wasInvalid,inputValid:f.checkValidity(),formValid:form.checkValidity(),rpcCount:__mock.events.length,submitCount:__nativeThemeSubmits};form.querySelector('button[type=submit]').click();return result})()`);
   assert.equal(before.wasInvalid,true);assert.equal(before.inputValid,true);assert.equal(before.formValid,true);
   await wait(c,"document.getElementById('public-submit-status').dataset.state==='success'&&!guestPublishing&&document.getElementById('f-theme-preset').value===''");
   const after=await c.ev('({theme:__mock.lesson.theme,rpcCount:__mock.events.length,submitCount:__nativeThemeSubmits})');
   assert.equal(after.theme,choice);assert.equal(after.rpcCount-before.rpcCount,2);assert.equal(after.submitCount-before.submitCount,1);
   report.validationRecovery.push({choice,nativeValid:true,mockSubmission:true});
  }
  assert.equal(await c.ev("(()=>{const s=document.getElementById('f-theme-preset'),f=document.getElementById('f-theme');s.value='__custom__';s.dispatchEvent(new Event('change',{bubbles:true}));f.value=' \u3000 ';f.dispatchEvent(new Event('input',{bubbles:true}));const invalid=!f.checkValidity();document.getElementById('lesson-form').reset();return invalid})()"),true);
  await wait(c,"document.getElementById('f-theme-preset').value===''&&!document.getElementById('f-theme').required");
  assert.deepEqual(await c.ev("(()=>{__fillThemeValidationForm();const f=document.getElementById('f-theme');return {value:f.value,inputValid:f.checkValidity(),formValid:document.getElementById('lesson-form').checkValidity(),validationMessage:f.validationMessage}})()"),{value:'',inputValid:true,formValid:true,validationMessage:''});report.resetClearsValidation=true;
  report.mockSubmissions=[];
  for(const theme of ['中秋節','海風與老照片']){
   await c.ev(`(()=>{go('create');const s=document.getElementById('f-theme-preset'),f=document.getElementById('f-theme');s.value=${theme==='中秋節'?"'中秋節'":"'__custom__'"};s.dispatchEvent(new Event('change',{bubbles:true}));${theme==='中秋節'?'':`f.value=${JSON.stringify(theme)};f.dispatchEvent(new Event('input',{bubbles:true}));`}document.querySelector('[data-ai-field=title]').click();__acceptAiReplacement();document.getElementById('f-category').value='懷舊活動';document.getElementById('f-goal').value='離線檢查主題欄位';document.getElementById('f-main').value='使用合成教案資料';document.getElementById('public-publish-consent').checked=true;document.querySelector('#lesson-form button[type=submit]').click()})()`);
   await wait(c,"document.getElementById('public-submit-status').dataset.state==='success'&&!guestPublishing&&document.getElementById('f-theme-preset').value===''");
   const r=await c.ev("({theme:__mock.lesson.theme,detail:document.getElementById('detail-content').textContent,reset:document.getElementById('f-theme').value===''&&document.getElementById('theme-custom-field').classList.contains('hide')})");
   assert.equal(r.theme,theme);assert.ok(r.detail.includes(theme));assert.equal(r.reset,true);report.mockSubmissions.push({theme,payload:true,detail:true,reset:true});
  }
  await c.ev("go('create');document.getElementById('f-theme-preset').value='__custom__';document.getElementById('f-theme-preset').dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('f-theme').value='失敗時保留的地方故事';document.getElementById('f-theme').dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('f-title').value='離線失敗情境';document.getElementById('f-category').value='懷舊活動';document.getElementById('f-goal').value='保留主題';document.getElementById('f-main').value='合成資料';document.getElementById('public-publish-consent').checked=true;__mock.failNext=true;document.querySelector('#lesson-form button[type=submit]').click()");
  await wait(c,"document.getElementById('public-submit-status').dataset.state==='error'&&!guestPublishing");
  assert.equal(await c.ev("document.getElementById('f-theme').value"),'失敗時保留的地方故事');assert.equal(await c.ev("document.getElementById('f-theme-preset').value"),'__custom__');report.failurePreservesTheme=true;
  await c.ev("document.getElementById('lesson-form').reset();clearTimeout(toastTimer);document.getElementById('toast').classList.remove('show')");
  await wait(c,"document.getElementById('theme-custom-field').classList.contains('hide')");
  report.viewports=[];
  for(const width of [1440,1366,768,390,320])for(const custom of [false,true]){
   await c.call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
   await c.ev(`(()=>{go('create');const s=document.getElementById('f-theme-preset');s.value=${custom?"'__custom__'":"'中秋節'"};s.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('f-title').value=${custom?"'我的家鄉記憶'":"'中秋團圓分享'"};document.getElementById('f-category').value='懷舊活動';if(${custom}){document.getElementById('f-theme').value='巷口的老商店';document.getElementById('f-theme').dispatchEvent(new Event('input',{bubbles:true}))}document.activeElement?.blur();window.scrollTo({top:0,behavior:'instant'})})()`);
   const r=await c.ev("(()=>{const s=document.getElementById('f-theme-preset'),box=s.getBoundingClientRect(),form=document.getElementById('lesson-form').getBoundingClientRect(),time=document.getElementById('f-time').getBoundingClientRect();return {noOverflow:document.documentElement.scrollWidth<=innerWidth,withinForm:box.left>=form.left&&box.right<=form.right+1,label:s.labels[0].textContent,height:box.height,customVisible:!document.getElementById('theme-custom-field').classList.contains('hide'),aligned:innerWidth<1000||Math.abs(time.top-box.top)<1}})()");
   assert.equal(r.noOverflow,true,JSON.stringify({width,custom,r}));assert.equal(r.withinForm,true);assert.equal(r.label,'主題性');assert.ok(r.height>=44);assert.equal(r.customVisible,custom);report.viewports.push({width,custom,noOverflow:true});
   assert.equal(r.aligned,true,'Theme and duration inputs should align on desktop: '+JSON.stringify({width,custom,r}));
   if(out&&[1440,390].includes(width))writeFileSync(join(out,`theme-${custom?'custom':'preset'}-${width}.png`),Buffer.from((await c.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
  }
  report.errors=await c.ev('__errors');assert.deepEqual(report.errors,[]);assert.equal(report.blockedExternalRequests,0);report.passed=true;
  if(out)writeFileSync(join(out,'theme-browser.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
 }finally{c?.close();if(context)await browser.call('Target.disposeBrowserContext',{browserContextId:context});browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
