/* Local-only browser verification for gated prototype AI assistance.
 * All external requests are mocked or blocked. No real AI, DB or Storage writes.
 */
const assert=require('node:assert/strict');
const {mkdirSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const base=process.argv[2]||'http://127.0.0.1:8765/',out=process.argv[3];
assert.ok(['127.0.0.1','localhost'].includes(new URL(base).hostname),'Local preview only');if(out)mkdirSync(out,{recursive:true});
class CDP{
 constructor(ws){this.ws=ws;this.seq=0;this.pending=new Map();this.events=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=this.pending.get(m.id);if(p){this.pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}}else this.events.get(m.method)?.(m.params)});}
 static async open(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})});return new CDP(ws)}
 call(method,params={}){return new Promise((resolve,reject)=>{const id=++this.seq,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout: '+method))},90000);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}))})}
 async ev(source){const r=await this.call('Runtime.evaluate',{expression:source,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value}
 close(){this.ws.close()}
}
const mockSdk=`(()=>{window.__aiMock={rpcCalls:0,submitEvents:0};window.__aiErrors=[];addEventListener('error',e=>__aiErrors.push(e.message));addEventListener('unhandledrejection',e=>__aiErrors.push(String(e.reason)));const client={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}},rpc(){__aiMock.rpcCalls++;throw Error('Writes forbidden in AI UI test')},from(table){if(!['lesson_plans','community_lessons','lesson_admins'].includes(table))throw Error('Private data forbidden');const q={select:()=>q,order:()=>q,range:async()=>({data:[]}),eq:()=>q,maybeSingle:async()=>({data:null}),then(resolve,reject){return Promise.resolve({data:[]}).then(resolve,reject)}};return q}};window.supabase={createClient:()=>client};window.fetch=async()=>{throw Error('Unexpected external fetch')};})();`;
async function wait(c,s){for(let i=0;i<300;i++){if(await c.ev(s))return;await new Promise(r=>setTimeout(r,50))}throw Error('Wait failed: '+s)}
(async()=>{
 const version=await(await fetch('http://127.0.0.1:9334/json/version')).json(),browser=await CDP.open(version.webSocketDebuggerUrl);
 let context,c;const report={url:base,mode:'offline browser UI; no real AI, DB or Storage writes',blockedRequests:0};
 const gated=['materials','prep','safety','warm','main','close'];
 try{
  context=(await browser.call('Target.createBrowserContext')).browserContextId;
  const {targetId}=await browser.call('Target.createTarget',{url:'about:blank',browserContextId:context});
  const tabs=await(await fetch('http://127.0.0.1:9334/json/list')).json();c=await CDP.open(tabs.find(x=>x.id===targetId).webSocketDebuggerUrl);
  c.events.set('Fetch.requestPaused',async({requestId,request})=>{try{
   if(request.url.includes('/@supabase/supabase-js'))return await c.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from(mockSdk).toString('base64')});
   if(request.url===new URL('supabase-config.js',base).href)return await c.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from("window.PLAY_EVERYDAY_SUPABASE_CONFIG={url:'https://offline.invalid',publishableKey:'sb_publishable_mock',publicSubmissionsEnabled:true,submissionsEnabled:false,guestAttachmentsEnabled:true};").toString('base64')});
   if(new URL(request.url).origin===new URL(base).origin&&request.method==='GET')return await c.call('Fetch.continueRequest',{requestId});
   report.blockedRequests++;await c.call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
  }catch(error){console.error(error);process.exitCode=1}});
  await c.call('Page.enable');await c.call('Runtime.enable');await c.call('Network.enable');await c.call('Network.setCacheDisabled',{cacheDisabled:true});await c.call('Fetch.enable',{patterns:[{urlPattern:'*'}]});await c.call('Page.navigate',{url:base});
  await wait(c,"document.readyState==='complete'&&typeof go==='function'&&!!window.__aiMock");await c.ev("go('create')");
  const fields=await c.ev("[...document.querySelectorAll('[data-ai-field]')].map(b=>b.dataset.aiField).sort()");
  assert.deepEqual(fields,['title','goal',...gated].sort(),'Add separate material, preparation and safety controls');
  assert.equal(await c.ev("[...document.querySelectorAll('[data-ai-field]')].every(b=>b.type==='button')"),true);
  assert.equal(await c.ev("[...document.querySelectorAll('[data-ai-field]')].filter(b=>!['title','goal'].includes(b.dataset.aiField)).every(b=>!b.disabled&&b.getAttribute('aria-disabled')==='true')"),true);
  assert.equal(await c.ev("!document.querySelector('[data-ai-field=title]').disabled&&!document.querySelector('[data-ai-field=goal]').disabled"),true);
  assert.equal(await c.ev("['f-materials','f-prep','f-safety','f-warm','f-main','f-close'].every(id=>!document.getElementById(id).disabled)"),true);
  report.initialGate={belowBasicsClickableButGuarded:true,basicAssistanceAvailable:true,manualEditingAvailable:true};
  await c.ev(`window.__setAi=(id,value)=>{const f=document.getElementById(id);f.value=value;f.dispatchEvent(new Event(f.tagName==='SELECT'?'change':'input',{bubbles:true}))};window.__fillAi=(overrides={})=>{const values=Object.assign({'f-title':'中秋回憶分享','f-category':'懷舊活動','f-theme-preset':'中秋節','f-time':'40','f-target':'可坐姿參與並自由選擇分享的長者','f-goal':'透過圖片或物件分享團圓回憶'},overrides);for(const [id,value]of Object.entries(values))__setAi(id,value)};window.__aiFormatCalls=0;window.__originalAiDraft=aiDraft;aiDraft=(...args)=>{__aiFormatCalls++;return __originalAiDraft(...args)};document.getElementById('lesson-form').addEventListener('submit',()=>__aiMock.submitEvents++);`);
  for(const field of gated){
   const before=await c.ev(`({text:document.getElementById(aiTargets[${JSON.stringify(field)}]).value,calls:__aiFormatCalls})`);
   await c.ev(`document.querySelector('[data-ai-field=${field}]').click()`);
   assert.equal(await c.ev("document.getElementById('ai-basic-dialog').open"),true,'A real click must open the basic-data reminder: '+field);
   assert.ok((await c.ev("document.getElementById('ai-basic-dialog').textContent")).includes('基本資料'));
   await c.ev("document.getElementById('ai-basic-close').click()");
   await c.ev(`requestAiSuggestion(${JSON.stringify(field)})`);
   const after=await c.ev(`({text:document.getElementById(aiTargets[${JSON.stringify(field)}]).value,calls:__aiFormatCalls})`);assert.deepEqual(after,before,'Guard direct requests: '+field);
   await c.ev("document.getElementById('ai-basic-close').click()");
  }
  report.clickRemindersAndDirectRequestsBlocked=true;
  await c.ev("__fillAi({'f-time':'','f-target':''});document.querySelector('[data-ai-field=materials]').click()");
  const reminder=await c.ev("({open:document.getElementById('ai-basic-dialog').open,text:document.getElementById('ai-basic-dialog').textContent,missing:getAiBasicState().missing.length})");
  assert.equal(reminder.open,true);assert.equal(reminder.missing,2);assert.ok(reminder.text.includes('預估時間')&&reminder.text.includes('適用對象'));
  await c.ev("document.getElementById('ai-basic-return').click()");assert.equal(await c.ev('document.activeElement.id'),'f-time');
  await c.ev("__fillAi({'f-theme-preset':''});document.querySelector('[data-ai-field=main]').click();document.getElementById('ai-basic-return').click()");assert.equal(await c.ev('document.activeElement.id'),'f-theme-preset');
  report.reminderMissingFieldsAndReturnFocus=true;
  await c.ev("__fillAi({'f-goal':''})");assert.equal(await c.ev('getAiBasicState().ready'),false);
  await c.ev("document.querySelector('[data-ai-field=goal]').click()");
  assert.equal(await c.ev('getAiBasicState().ready'),true,'Basic goal assistance must not be circularly blocked');
  report.basicGoalUnlocks=true;
  report.missingFields=[];
  for(const [id,label]of [['f-title','教案名稱'],['f-category','活動類別'],['f-theme-preset','主題'],['f-time','預估時間'],['f-target','適用對象'],['f-goal','活動目標']]){
   await c.ev(`__fillAi();__setAi(${JSON.stringify(id)},'')`);
   assert.equal(await c.ev('getAiBasicState().ready'),false,id);
   assert.equal(await c.ev("[...document.querySelectorAll('[data-ai-field]')].filter(b=>!['title','goal'].includes(b.dataset.aiField)).every(b=>!b.disabled&&b.getAttribute('aria-disabled')==='true')"),true,id);
   assert.ok((await c.ev("document.getElementById('ai-basic-status').textContent")).includes(label),id);report.missingFields.push({id,blocked:true});
  }
  for(const value of ['0','-1','1.5','601','1e2']){await c.ev(`__fillAi();__setAi('f-time',${JSON.stringify(value)})`);assert.equal(await c.ev('getAiBasicState().ready'),false,'Invalid time '+value)}
  for(const [id,text]of [['f-title','　 '],['f-target','　 '],['f-goal','　 ']]){await c.ev(`__fillAi();__setAi(${JSON.stringify(id)},${JSON.stringify(text)})`);assert.equal(await c.ev('getAiBasicState().ready'),false,id)}
  await c.ev("__fillAi();__setAi('f-theme-preset','__custom__');__setAi('f-theme','　 ')");assert.equal(await c.ev('getAiBasicState().ready'),false);report.invalidBasicsBlocked=true;
  await c.ev("__fillAi();__setAi('f-goal','透過圖片或物件分享團圓回憶')");report.generated=[];
  for(const field of gated){
   await c.ev(`__setAi(aiTargets[${JSON.stringify(field)}],'');document.querySelector('[data-ai-field=${field}]').click()`);
   const text=await c.ev(`document.getElementById(aiTargets[${JSON.stringify(field)}]).value`);
   assert.ok(text.length>0,field);
   for(const token of ['中秋回憶分享','懷舊活動','中秋節','40','可坐姿參與並自由選擇分享的長者','透過圖片或物件分享團圓回憶'])assert.ok(text.includes(token),field+' missing '+token);
   if(field==='warm')assert.ok(text.includes('現實導向'));
   report.generated.push({field,usesAllBasics:true});
  }
  const original='我已寫好的活動前準備，請勿自動改。';
  await c.ev(`__setAi('f-prep',${JSON.stringify(original)});document.querySelector('[data-ai-field=prep]').click()`);
  assert.equal(await c.ev("document.getElementById('ai-replace-dialog').open"),true);assert.equal(await c.ev("document.getElementById('f-prep').value"),original);
  await c.ev("document.getElementById('ai-replace-cancel').click()");assert.equal(await c.ev("document.getElementById('f-prep').value"),original);
  await c.ev("document.querySelector('[data-ai-field=prep]').click()");
  for(const type of ['keyDown','keyUp'])await c.call('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait(c,"!document.getElementById('ai-replace-dialog').open");assert.equal(await c.ev("document.getElementById('f-prep').value"),original);
  report.overwriteCancelAndEscape=true;
  await c.ev("document.querySelector('[data-ai-field=prep]').click();__setAi('f-title','確認時資料已經改變');document.getElementById('ai-replace-apply').click()");
  assert.equal(await c.ev("document.getElementById('f-prep').value"),original);await c.ev("if(document.getElementById('ai-replace-dialog').open)document.getElementById('ai-replace-cancel').click()");
  await c.ev("__fillAi();document.querySelector('[data-ai-field=prep]').click();__setAi('f-prep','新的人工修改');document.getElementById('ai-replace-apply').click()");
  assert.equal(await c.ev("document.getElementById('f-prep').value"),'新的人工修改');await c.ev("if(document.getElementById('ai-replace-dialog').open)document.getElementById('ai-replace-cancel').click()");
  await c.ev("document.querySelector('[data-ai-field=prep]').click();__setAi('f-goal','');document.getElementById('ai-replace-apply').click()");
  assert.equal(await c.ev("document.getElementById('f-prep').value"),'新的人工修改');await c.ev("if(document.getElementById('ai-replace-dialog').open)document.getElementById('ai-replace-cancel').click()");report.staleConfirmationRejected=true;
  await c.ev("if(document.getElementById('ai-basic-dialog').open)document.getElementById('ai-basic-close').click()");
  await c.ev("__fillAi();document.querySelector('[data-ai-field=prep]').click();document.getElementById('ai-replace-apply').click()");
  assert.ok((await c.ev("document.getElementById('f-prep').value")).includes('中秋回憶分享'));assert.equal(await c.ev("document.getElementById('ai-replace-dialog').open"),false);report.confirmedReplace=true;
  await c.ev("window.__oldShowModal=document.getElementById('ai-replace-dialog').showModal;document.getElementById('ai-replace-dialog').showModal=()=>{throw Error('controlled unsupported dialog')}");
  const preserved=await c.ev("document.getElementById('f-prep').value");await c.ev("requestAiSuggestion('prep')");assert.equal(await c.ev("document.getElementById('f-prep').value"),preserved);
  await c.ev("document.getElementById('ai-replace-dialog').showModal=__oldShowModal");report.dialogFailurePreservesText=true;
  await c.ev("guestPublishing=true;refreshAiAssistUi()");const busyText=await c.ev("document.getElementById('f-safety').value");await c.ev("requestAiSuggestion('safety')");assert.equal(await c.ev("document.getElementById('f-safety').value"),busyText);await c.ev("guestPublishing=false;refreshAiAssistUi()");report.busyBlocked=true;
  await c.ev("__fillAi({'f-title':'聖誕圖像分享','f-category':'社交/團康','f-theme-preset':'聖誕節','f-time':'25','f-target':'偏好安靜聆聽的參與者','f-goal':'透過選擇圖片表達喜好'});__setAi('f-warm','');document.querySelector('[data-ai-field=warm]').click()");
  const fresh=await c.ev("document.getElementById('f-warm').value");for(const token of ['聖誕圖像分享','社交/團康','聖誕節','25','偏好安靜聆聽的參與者','透過選擇圖片表達喜好'])assert.ok(fresh.includes(token));assert.ok(!fresh.includes('中秋回憶分享'));report.latestBasicsUsed=true;
  await c.ev("document.getElementById('lesson-form').reset()");await wait(c,"!getAiBasicState().ready&&document.getElementById('f-theme-preset').value===''");
  assert.equal(await c.ev("[...document.querySelectorAll('[data-ai-field]')].filter(b=>!['title','goal'].includes(b.dataset.aiField)).every(b=>!b.disabled&&b.getAttribute('aria-disabled')==='true')"),true);report.resetRestoresGuard=true;
  await c.ev("sessionStorage.setItem('playeveryday-pending-draft',JSON.stringify({fields:{title:'原有教案',category:'懷舊活動',theme:'舊稿的地方故事',duration:'30',target:'自由選擇參與的長者',goal:'分享生活回憶'},hadFiles:false}));restoreFormDraft()");
  assert.equal(await c.ev('getAiBasicState().ready'),true);assert.equal(await c.ev("document.getElementById('f-theme-preset').value"),'__custom__');assert.equal(await c.ev("document.querySelector('[data-ai-field=materials]').disabled"),false);report.restoredBasicsUnlock=true;
  report.viewports=[];
  for(const width of [1440,1366,768,390,320])for(const state of ['locked','ready','dialog','missing-reminder']){
   await c.call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
   await c.ev("if(document.getElementById('ai-replace-dialog').open)document.getElementById('ai-replace-cancel').click();if(document.getElementById('ai-basic-dialog').open)document.getElementById('ai-basic-close').click();document.getElementById('lesson-form').reset()");await wait(c,'!getAiBasicState().ready');
   if(state!=='locked')await c.ev("__fillAi()");
   if(state==='dialog')await c.ev("__setAi('f-prep','已寫好的人工準備內容');document.querySelector('[data-ai-field=prep]').click()");
   if(state==='missing-reminder')await c.ev("__setAi('f-time','');__setAi('f-target','');document.querySelector('[data-ai-field=materials]').click()");
   await c.ev("clearTimeout(toastTimer);document.getElementById('toast').classList.remove('show');document.getElementById('f-materials').closest('.form-section').scrollIntoView({block:'start',behavior:'instant'})");
   const layout=await c.ev("(()=>{const fits=[...document.querySelectorAll('dialog[open]')].every(d=>{const r=d.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1});return {noOverflow:document.documentElement.scrollWidth<=innerWidth,dialogFits:fits,statusVisible:!!document.getElementById('ai-basic-status').textContent}})()");
   assert.equal(layout.noOverflow,true,JSON.stringify({width,state,layout}));assert.equal(layout.dialogFits,true);assert.equal(layout.statusVisible,true);report.viewports.push({width,state,noOverflow:true});
   if(out&&[1440,390].includes(width))writeFileSync(join(out,`ai-${state}-${width}.png`),Buffer.from((await c.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
  }
  report.prototypeDisclosure=await c.ev("document.querySelector('#view-create .ai-note').textContent");assert.ok(report.prototypeDisclosure.includes('示範'));
  report.rpcCalls=await c.ev('__aiMock.rpcCalls');report.formSubmits=await c.ev('__aiMock.submitEvents');report.errors=await c.ev('__aiErrors');
  assert.equal(report.rpcCalls,0);assert.equal(report.formSubmits,0);assert.equal(report.blockedRequests,0);assert.deepEqual(report.errors,[]);report.passed=true;
  if(out)writeFileSync(join(out,'ai-assist-browser.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{c?.close();if(context)await browser.call('Target.disposeBrowserContext',{browserContextId:context});browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
