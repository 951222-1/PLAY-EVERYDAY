// Real Chromium UI on localhost with read-only, offline Supabase fixtures.
const assert=require('node:assert/strict');
const {mkdirSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const base=new URL(process.argv[2]||'http://127.0.0.1:8765/');
const out=process.argv[3];
assert.ok(base.protocol==='http:'&&base.hostname==='127.0.0.1','Local preview only');
const categories=['懷舊活動','體適能/運動','手工藝/藝術','認知訓練','音樂活動','園藝活動','社交/團康'];
const chrome='http://127.0.0.1:9334';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function connect(url){
  const ws=new WebSocket(url),pending=new Map();let id=0,onPause;
  ws.addEventListener('message',({data})=>{
    const m=JSON.parse(data);
    if(m.method==='Fetch.requestPaused')onPause?.(m.params);
    const task=pending.get(m.id);if(!task)return;
    pending.delete(m.id);clearTimeout(task.timer);
    if(m.error)task.reject(Error(m.error.message));else task.resolve(m.result);
  });
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  function call(method,params={}){
    return new Promise((resolve,reject)=>{
      const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP timeout: '+method));},10000);
      pending.set(key,{resolve,reject,timer});ws.send(JSON.stringify({id:key,method,params}));
    });
  }
  async function ev(expression){
    const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  return {call,ev,close:()=>ws.close(),handleRequests:fn=>{onPause=fn;}};
}
const fixture=`window.__errors=[];window.__writes=[];
addEventListener('error',e=>{if(e.message)__errors.push(e.message)});
addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)));
const originalConsoleError=console.error.bind(console);console.error=(...args)=>{__errors.push(args.map(String).join(' '));originalConsoleError(...args)};
document.addEventListener('submit',e=>{if(e.target.id==='lesson-form')__writes.push('lesson-form')},true);
window.PLAY_EVERYDAY_SUPABASE_CONFIG={url:'https://offline.invalid',publishableKey:'offline-test',publicSubmissionsEnabled:true,submissionsEnabled:false,guestAttachmentsEnabled:true};
window.supabase={createClient:()=>({
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}},
  from(table){if(!['community_lessons','lesson_plans'].includes(table))throw Error('Unexpected database table '+table);const q={select:()=>q,order:()=>q,range:async()=>({data:[]}),then:resolve=>Promise.resolve({data:[]}).then(resolve)};return q},
  rpc(name){__writes.push(name);throw Error('Unexpected mutation')}
})};`;

(async()=>{
  const version=await(await fetch(chrome+'/json/version')).json(),browser=await connect(version.webSocketDebuggerUrl);
  let context,page;
  const report={url:base.href,chrome:version.Browser,unexpectedRequests:[],interceptErrors:[],viewports:[]};
  try{
    context=(await browser.call('Target.createBrowserContext')).browserContextId;
    const {targetId}=await browser.call('Target.createTarget',{url:'about:blank',browserContextId:context});
    const tabs=await(await fetch(chrome+'/json/list')).json();page=await connect(tabs.find(t=>t.id===targetId).webSocketDebuggerUrl);
    page.handleRequests(async({requestId,request})=>{
      try{
        const url=new URL(request.url);
        if(request.method==='GET'&&(url.href===new URL('supabase-config.js',base).href||url.origin==='https://cdn.jsdelivr.net'&&url.pathname.startsWith('/npm/@supabase/supabase-js@'))){
          await page.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:''});
        }else if(request.method==='GET'&&url.origin===base.origin){
          await page.call('Fetch.continueRequest',{requestId});
        }else{
          report.unexpectedRequests.push(request.method+' '+url.origin+url.pathname);
          await page.call('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
        }
      }catch(e){report.interceptErrors.push(e.message);}
    });
    const {call,ev}=page;
    await call('Page.enable');await call('Runtime.enable');await call('Network.enable');
    await call('Network.setCacheDisabled',{cacheDisabled:true});
    await call('Fetch.enable',{patterns:[{urlPattern:'*'}]});
    await call('Page.addScriptToEvaluateOnNewDocument',{source:fixture});
    const viewport=width=>call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
    await viewport(1440);
    await call('Page.navigate',{url:base.href});
    let ready=false;
    for(let i=0;i<100;i++){if(await ev("document.readyState==='complete'&&document.getElementById('auth-open')?.textContent==='免登入投稿'")){ready=true;break;}await delay(50);}
    assert.ok(ready,'Loaded the local app and initialized the offline SDK');
    await ev("document.querySelector('[data-view=library]').click()");
    const group=await ev(`(()=>{const g=document.getElementById('library-categories'),s=document.getElementById('search');return g?{
      label:document.getElementById(g.getAttribute('aria-labelledby'))?.textContent,role:g.getAttribute('role'),
      below:g.getBoundingClientRect().top>=s.getBoundingClientRect().bottom,
      buttons:[...g.querySelectorAll('button')].map(b=>b.textContent.trim()),
      createOptions:[...document.getElementById('f-category').options].filter(o=>o.value).map(o=>o.value),
      duplicateSelectVisible:document.getElementById('category').checkVisibility()
    }:null})()`);
    assert.ok(group,'教案資料庫需要在搜尋欄下方直接顯示分類按鈕');
    assert.deepEqual(group,{label:'活動類別',role:'group',below:true,buttons:['全部類別',...categories],createOptions:categories,duplicateSelectVisible:false});
    report.categories=group.createOptions;
    await ev(`window.__libraryState=()=>({
      selected:[...document.querySelectorAll('#library-categories [aria-pressed=true]')].map(b=>b.textContent.trim()),
      category:document.getElementById('category').value,query:document.getElementById('search').value,
      rows:[...document.querySelectorAll('#lesson-list .lesson-row')].map(r=>({id:r.dataset.id,title:r.querySelector('h3').textContent,category:r.querySelector('.meta .tag').textContent,tag:[...r.querySelectorAll('.meta .tag')].at(-1)?.textContent})),
      total:document.getElementById('result-count').textContent,empty:!!document.querySelector('#lesson-list .empty')
    })`);
    const state=()=>ev('__libraryState()');
    const button=i=>`document.querySelectorAll('#library-categories button')[${i}]`;
    const click=i=>ev(`${button(i)}.click()`);
    const initial=await state();
    assert.deepEqual(initial.selected,['全部類別']);assert.equal(initial.category,'');
    assert.equal(initial.total,'14 份教案');assert.equal(initial.rows.length,14);
    assert.ok(initial.rows.every(r=>r.tag==='示範'),'Built-in examples must remain visibly labelled');
    // Real pointer click on the first category, followed by the full ordered set.
    const point=await ev(`(()=>{const r=${button(1)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    for(const type of ['mousePressed','mouseReleased'])await call('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    assert.deepEqual((await state()).selected,[categories[0]]);
    for(const [index,category] of categories.entries()){
      await click(index+1);
      const r=await state(),expected=initial.rows.filter(x=>x.category===category);
      assert.equal(expected.length,2,category);
      assert.deepEqual(r,{selected:[category],category,query:'',rows:expected,total:`${expected.length} 份教案`,empty:expected.length===0},category);
    }
    await click(0);assert.deepEqual(await state(),initial);
    await ev("document.getElementById('search').focus()");
    await call('Input.insertText',{text:'踏步'});
    const key=async(key,code,windowsVirtualKeyCode)=>{
      await call('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode,...(key===' '?{text:' '}: {})});
      await call('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode});
    };
    await key('Tab','Tab',9);assert.equal(await ev('document.activeElement.textContent.trim()'),'全部類別');
    await key('Tab','Tab',9);assert.equal(await ev('document.activeElement.textContent.trim()'),'懷舊活動');
    await key(' ','Space',32);
    assert.deepEqual(await state(),{selected:['懷舊活動'],category:'懷舊活動',query:'踏步',rows:[],total:'0 份教案',empty:true});
    assert.equal(await ev('document.activeElement.textContent.trim()'),'懷舊活動');
    await click(0);assert.equal((await state()).query,'踏步');assert.deepEqual((await state()).rows.map(r=>r.title),['節奏踏步操']);
    report.keyboardAndCombinedSearch=true;
    await click(2);const selected=await state();assert.equal(selected.category,'體適能/運動');
    await ev("document.querySelector('#lesson-list .lesson-row button').click()");
    assert.equal(await ev("document.querySelector('.view.active').id"),'view-detail');
    await ev("document.querySelector('#view-detail [data-go=library]').click()");
    assert.deepEqual(await state(),selected);
    await ev('loadSharedLessons()');assert.deepEqual(await state(),selected);
    await ev("document.querySelector('[data-view=home]').click();document.querySelector('[data-home-topic=craft]').click()");
    assert.deepEqual(await state(),{selected:['手工藝/藝術'],category:'手工藝/藝術',query:'',rows:initial.rows.filter(r=>r.category==='手工藝/藝術'),total:'2 份教案',empty:false});
    await ev("document.querySelector('[data-view=home]').click();document.getElementById('home-search').value='童年';document.querySelector('#home-search-form button[type=submit]').click()");
    assert.equal(await ev("document.querySelector('.view.active').id"),'view-library');
    assert.deepEqual((await state()).selected,['全部類別']);assert.equal((await state()).query,'童年');
    assert.deepEqual((await state()).rows.map(r=>r.title),['我的童年回憶']);
    report.navigationAndReadOnlyRefresh=true;
    await ev("const searchField=document.getElementById('search');searchField.value='';searchField.dispatchEvent(new Event('input',{bubbles:true}));document.activeElement.blur();window.scrollTo({top:0,behavior:'instant'})");
    report.lessonDetails=[];
    for(const plan of initial.rows){
      await ev(`document.querySelector('#lesson-list .lesson-row[data-id="${plan.id}"] button').click()`);
      const detail=await ev(`(()=>{const article=document.querySelector('#detail-content .lesson-detail');return {
        active:document.querySelector('.view.active').id,title:article.querySelector('h2').textContent,
        tags:[...article.querySelectorAll('.detail-top .tag')].map(t=>t.textContent),
        duration:Number(article.querySelector('.detail-top .meta>span:last-child').textContent.match(/[0-9]+/u)?.[0]),
        blocks:[...article.querySelectorAll('.detail-block')].map(b=>[b.querySelector('h3').textContent,b.querySelector('p').textContent]),
        stages:[...article.querySelectorAll('.timeline .stage')].map(s=>[s.querySelector('h4').textContent,Number(s.querySelector('.time').textContent.split(' ')[0]),s.querySelector('p').textContent]),
        disclosure:article.querySelector('.footnote').textContent,hasAttachments:!!document.querySelector('#detail-attachments a')
      }})()`);
      assert.equal(detail.active,'view-detail');assert.equal(detail.title,plan.title);
      assert.equal(detail.tags[0],plan.category);assert.ok(detail.tags.includes('示範'));
      assert.deepEqual(detail.blocks.map(b=>b[0]),['適用對象／參與提醒','所需材料','活動前準備','安全提醒','調整方式','活動後觀察']);
      assert.ok(detail.blocks.every(b=>b[1]&&!b[1].includes('尚未填寫')));
      assert.deepEqual(detail.stages.map(s=>s[0]),['暖身開場','主要活動','收尾分享']);
      assert.ok(detail.stages.every(s=>s[1]>0&&s[2]&&!s[2].includes('尚未填寫')));
      assert.equal(detail.stages.reduce((total,s)=>total+s[1],0),detail.duration);
      assert.match(detail.disclosure,/^示範教案：/);assert.equal(detail.hasAttachments,false);
      report.lessonDetails.push({title:plan.title,category:plan.category,minutes:detail.duration});
      await ev("document.querySelector('#view-detail [data-go=library]').click()");
    }
    for(const width of [1440,768,390,320]){
      await viewport(width);
      const layout=await ev(`(()=>{const g=document.getElementById('library-categories'),rects=[...g.querySelectorAll('button')].map(b=>b.getBoundingClientRect());return {
        width:innerWidth,scrollWidth:document.documentElement.scrollWidth,groupRows:new Set(rects.map(r=>r.top)).size,
        touchTargets:rects.every(r=>r.height>=44&&r.width>=44),inside:rects.every(r=>r.left>=0&&r.right<=innerWidth),
        beforeResults:g.getBoundingClientRect().bottom<=document.getElementById('result-count').getBoundingClientRect().top,
        dpr:devicePixelRatio,scale:visualViewport.scale
      }})()`);
      assert.equal(layout.width,width);assert.ok(layout.scrollWidth<=width&&layout.touchTargets&&layout.inside&&layout.beforeResults,JSON.stringify(layout));
      assert.equal(layout.dpr,1);assert.equal(layout.scale,1);report.viewports.push(layout);
      const screenshot=async name=>{
        mkdirSync(out,{recursive:true});
        const {data}=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
        writeFileSync(join(out,`${name}-${width}.png`),Buffer.from(data,'base64'));
      };
      if(out&&[1440,390].includes(width))await screenshot('library-categories');
      await ev("document.querySelector('#lesson-list [data-id=season-paper-collage] button').click();window.scrollTo({top:0,behavior:'instant'})");
      layout.detailFits=await ev(`(()=>{const detail=document.querySelector('#detail-content .lesson-detail');return document.documentElement.scrollWidth<=innerWidth&&[...detail.querySelectorAll('.stage,.detail-block')].every(node=>{const r=node.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&node.scrollWidth<=node.clientWidth})})()`);
      assert.ok(layout.detailFits,`New lesson detail at ${width}px`);
      if(out&&[1440,390].includes(width))await screenshot('demo-detail');
      await ev("document.querySelector('#view-detail [data-go=library]').click();window.scrollTo({top:0,behavior:'instant'})");
    }
    assert.deepEqual(await state(),initial,'No fixture records or filters remain at the end');
    report.errors=await ev('__errors');report.writes=await ev('__writes');
    assert.deepEqual(report.errors,[]);assert.deepEqual(report.writes,[]);
    assert.deepEqual(report.unexpectedRequests,[]);assert.deepEqual(report.interceptErrors,[]);
    console.log(JSON.stringify({...report,passed:true},null,2));
  }finally{
    if(page)page.close();
    if(context)await browser.call('Target.disposeBrowserContext',{browserContextId:context});
    browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
