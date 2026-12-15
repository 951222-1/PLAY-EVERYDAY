const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const html=readFileSync(join(__dirname,'../index.html'),'utf8');
// Execute the actual production AI block. This small DOM fixture models event
// bubbling, native validity, modal lifecycle and reset timers; browser tests
// separately exercise the browser's own constraint validation implementation.
function harness(){
 const nodes=new Map(),timers=[],messages=[];
 const node=id=>{if(!nodes.has(id))nodes.set(id,{id,value:'',disabled:false,validity:{valid:true},dataset:{},handlers:{},attrs:{},textContent:'',open:false,addEventListener(type,fn){(this.handlers[type]??=[]).push(fn)},dispatchEvent(event){for(const fn of this.handlers[event.type]||[])fn(event);if(event.bubbles&&id!=='lesson-form')node('lesson-form').dispatchEvent(event);return true},setAttribute(k,v){this.attrs[k]=String(v)},checkValidity(){return this.validity.valid},focus(){this.focused=true},showModal(){this.open=true},close(){this.open=false;this.dispatchEvent({type:'close'})}});return nodes.get(id)};
 const buttons=[...html.matchAll(/<button\b([^>]*data-ai-field="([^"]+)"[^>]*)>/g)].map(m=>{const b=node('ai-'+m[2]);b.dataset.aiField=m[2];b.disabled=/\sdisabled(?:\s|=|$)/.test(m[1]);return b});
 const ctx=vm.createContext({document:{getElementById:node,querySelectorAll:s=>s==='[data-ai-field]'?buttons:[]},guestPublishing:false,toast:m=>messages.push(m),Event:class{constructor(type,opts={}){this.type=type;Object.assign(this,opts)}},setTimeout:fn=>timers.push(fn)});
 const start=html.indexOf('const aiTargets='),end=html.indexOf('const allowedUploadTypes=',start);
 assert.ok(start>=0&&end>start);vm.runInContext(html.slice(start,end),ctx);
 const run=source=>vm.runInContext(source,ctx);
 function basics(){for(const [id,value] of Object.entries({'f-title':'港邊分享','f-category':'懷舊活動','f-theme':'童年回憶','f-time':'40','f-target':'可選坐姿的長者','f-goal':'選擇圖片並分享一段故事'}))node(id).value=value}
 return {node,run,ctx,buttons,messages,basics,flush(){while(timers.length)timers.shift()()}};
}
const gated=['materials','prep','safety','warm','main','close'];
test('common request revalidates rather than trusting disabled UI and reads fresh complete context for only the requested field',()=>{
 const app=harness();assert.equal(app.run('typeof requestAiSuggestion'),'function');
 for(const field of gated){app.run(`requestAiSuggestion('${field}')`);assert.equal(app.node('f-'+field).value,'');assert.match(app.node('ai-basic-status').textContent,/教案名稱/)}
 app.basics();app.node('f-time').value='1e2';app.run("requestAiSuggestion('main')");assert.equal(app.node('f-main').value,'');
 app.basics();app.node('ai-materials').dispatchEvent({type:'click'});const draft=app.node('f-materials').value;
 for(const text of ['港邊分享','懷舊活動','童年回憶','40','可選坐姿的長者','選擇圖片並分享一段故事','模板示範'])assert.ok(draft.includes(text),text);
 assert.equal(app.node('f-prep').value,'');assert.equal(app.node('f-title').value,'港邊分享');
 app.node('f-title').value='新版活動';app.node('f-time').value='55';app.node('f-target').value='新版對象';app.node('f-goal').value='新版目標';app.run("requestAiSuggestion('prep')");for(const text of ['新版活動','55','新版對象','新版目標'])assert.ok(app.node('f-prep').value.includes(text),text);
 const other=harness();other.run("requestAiSuggestion('title');requestAiSuggestion('goal')");assert.ok(other.node('f-title').value);assert.ok(other.node('f-goal').value,'No circular gate for basic assistance');
});
test('all six downstream drafts include bounded six-field summaries and distinct category-specific materials, preparation and safety',()=>{
 const app=harness();app.basics();
 const checks={'懷舊活動':/照片|回憶/,'體適能/運動':/動作|坐姿/,'手工藝/藝術':/紙|剪|創作|手撕/,'認知訓練':/卡|配對|計分/,'音樂活動':/音量|曲目|節拍/,'園藝活動':/盆|植物|土/,'社交/團康':/輪流|傳遞|話題/};
 for(const [category,pattern] of Object.entries(checks)){app.node('f-category').value=category;for(const field of gated){const draft=app.run(`aiDraft('${field}',getAiBasicState().basics)`);assert.equal(typeof draft,'string',field+' draft exists');for(const text of ['港邊分享',category,'童年回憶','40','可選坐姿的長者','選擇圖片並分享一段故事'])assert.ok(draft.includes(text),field+': '+text);assert.match(draft,pattern,field+': '+category);assert.match(draft,/模板示範/);assert.doesNotMatch(draft,/已改善|治療|療效|每人.*份|共\s*\d+\s*人/)} }
 app.node('f-title').value='名'.repeat(120);app.node('f-theme').value='題'.repeat(160);app.node('f-target').value='眾'.repeat(1000);app.node('f-goal').value='標'.repeat(2000);const before=app.run('JSON.stringify(getAiBasicState().basics)');
 for(const [field,max] of Object.entries({title:120,goal:2000,materials:2000,prep:2000,safety:2000,warm:3000,main:3000,close:3000})){const draft=app.run(`aiDraft('${field}',getAiBasicState().basics)`);assert.equal(typeof draft,'string');assert.ok(draft.length<=max,field+' bounded output')}
 assert.equal(app.run('JSON.stringify(getAiBasicState().basics)'),before,'Only generation summaries may be shortened');
});
test('every occupied target requires explicit dialog approval; cancel, Escape and unavailable dialog keep original text',()=>{
 assert.match(html,/<dialog\b[^>]*id="ai-replace-dialog"/);assert.match(html,/<button\b[^>]*id="ai-replace-apply"/);assert.match(html,/<button\b[^>]*id="ai-replace-cancel"/);
 for(const field of ['title','goal',...gated]){
  const app=harness();app.basics();const target=app.node('f-'+field),original=target.value||'原本的手寫文字';target.value=original;
  app.run(`requestAiSuggestion('${field}')`);assert.equal(target.value,original,field+' must not auto-overwrite');assert.equal(app.node('ai-replace-dialog').open,true);
  app.node('ai-replace-cancel').dispatchEvent({type:'click'});assert.equal(target.value,original);assert.equal(app.node('ai-replace-dialog').open,false);assert.equal(app.run('confirmAiReplacement()'),false);
  app.run(`requestAiSuggestion('${field}')`);app.node('ai-replace-dialog').dispatchEvent({type:'cancel'});app.node('ai-replace-dialog').close();assert.equal(app.run('confirmAiReplacement()'),false);assert.equal(target.value,original);
  app.run(`requestAiSuggestion('${field}')`);app.node('ai-replace-apply').dispatchEvent({type:'click'});assert.notEqual(target.value,original,field+' explicit approval applies');assert.equal(app.node('ai-replace-dialog').open,false);
 }
 for(const unavailable of ['missing','throws','no-open']){const app=harness();app.basics();app.node('f-materials').value=' \u3000 ';const dialog=app.node('ai-replace-dialog');dialog.showModal=unavailable==='missing'?undefined:unavailable==='throws'?()=>{throw Error('blocked')}:()=>{};app.run("requestAiSuggestion('materials')");assert.equal(app.node('f-materials').value,' \u3000 ');assert.equal(app.run('confirmAiReplacement()'),false)}
});
test('confirmation rejects changed basics, changed target, newly invalid native state and busy publishing',()=>{
 for(const field of ['title','goal',...gated])for(const change of ['f-title','f-category','f-theme','f-time','f-target','f-goal','target','invalid','busy']){
  const app=harness();app.basics();const target=app.node('f-'+field);if(!target.value)target.value='既有內容';app.run(`requestAiSuggestion('${field}')`);assert.equal(app.node('ai-replace-dialog').open,true);
  if(change==='target')target.value+='正在編輯';else if(change==='invalid')app.node('f-theme').validity.valid=false;else if(change==='busy')app.run('guestPublishing=true');else app.node(change).value+=' ';
  const before=target.value;assert.equal(app.run('confirmAiReplacement()'),false,field+' '+change);assert.equal(target.value,before,field+' '+change+' text kept');
 }
 const app=harness();app.basics();app.node('f-main').value='保留內容';app.run("requestAiSuggestion('main')");app.node('f-goal').value='';assert.equal(app.run('confirmAiReplacement()'),false);assert.equal(app.node('f-main').value,'保留內容');assert.match(app.node('ai-basic-status').textContent,/活動目標/);
});
test('a queued close event from an earlier dialog cannot discard a newly opened replacement',()=>{
 const app=harness();app.basics();app.node('f-materials').value='材料原文';app.node('f-prep').value='準備原文';app.run("requestAiSuggestion('materials');confirmAiReplacement();requestAiSuggestion('prep')");assert.equal(app.node('ai-replace-dialog').open,true);app.node('ai-replace-dialog').dispatchEvent({type:'close'});assert.equal(app.run('confirmAiReplacement()'),true);assert.notEqual(app.node('f-prep').value,'準備原文');
});
test('restored preset and legacy basics refresh the real gate without synthetic input events',()=>{
 for(const theme of ['中秋節','舊港口故事']){const app=harness();app.run('refreshAiAssistUi()');const fields={title:'還原的名稱',category:'懷舊活動',theme,duration:'40',target:'依意願參與',goal:'自由分享'};let stored=JSON.stringify({fields,hadFiles:false});app.ctx.sessionStorage={getItem:()=>stored,removeItem(){stored=null}};const ids={title:'f-title',category:'f-category',theme:'f-theme',duration:'f-time',target:'f-target',goal:'f-goal'};app.node('lesson-form').elements={namedItem:name=>app.node(ids[name])};app.ctx.syncThemePicker=()=>{}; // Picker itself is exercised by theme_picker tests; gate is production code.
  app.run(html.split(/\r?\n/).find(line=>line.startsWith('function restoreFormDraft(')));app.run('restoreFormDraft()');assert.equal(app.node('ai-main').attrs['aria-disabled'],'false');assert.equal(stored,null);assert.equal(app.node('f-theme').value,theme);
 }
 assert.ok(/finally\{[^\n]*guestPublishing=false;[^\n]*refreshAiAssistUi/.test(html),'After restoring submission control snapshots, recompute AI gate');
});
test('incomplete downstream clicks open a live missing-fields reminder and return focus to the first missing field',()=>{
 assert.ok(/<dialog\b[^>]*id="ai-basic-dialog"/.test(html),'Native basic-data reminder exists');
 const app=harness();app.basics();app.node('f-time').value='';app.node('f-target').value='';app.run('refreshAiAssistUi()');
 for(const field of gated){const button=app.node('ai-'+field);assert.equal(button.disabled,false);assert.equal(button.attrs['aria-disabled'],'true');button.dispatchEvent({type:'click'});assert.equal(app.node('ai-basic-dialog').open,true);assert.equal(app.node('f-'+field).value,'');const copy=app.node('ai-basic-missing').textContent;assert.match(copy,/預估時間/);assert.match(copy,/適用對象/);assert.doesNotMatch(copy,/教案名稱|活動類別|主題|活動目標/);app.node('ai-basic-close').dispatchEvent({type:'click'});assert.equal(app.node('ai-basic-dialog').open,false)}
 app.run("requestAiSuggestion('main')");app.node('ai-basic-return').dispatchEvent({type:'click'});assert.equal(app.node('f-time').focused,true);assert.equal(app.node('ai-basic-dialog').open,false);
 app.node('f-time').value='40';app.run("requestAiSuggestion('prep')");assert.doesNotMatch(app.node('ai-basic-missing').textContent,/預估時間/);app.node('ai-basic-return').dispatchEvent({type:'click'});assert.equal(app.node('f-target').focused,true);
 app.node('f-main').value='仍可手動填寫';for(const mode of ['missing','throws']){app.node('ai-basic-dialog').showModal=mode==='missing'?undefined:()=>{throw Error('unsupported')};assert.equal(app.run("requestAiSuggestion('main')"),false);assert.equal(app.node('f-main').value,'仍可手動填寫');assert.match(app.node('ai-basic-status').textContent,/適用對象/)}
 const absent=harness();absent.basics();absent.node('f-time').value='';absent.ctx.document.getElementById=id=>['ai-basic-dialog','ai-basic-missing'].includes(id)?null:absent.node(id);assert.doesNotThrow(()=>absent.run("requestAiSuggestion('main')"));assert.equal(absent.node('f-main').value,'');assert.match(absent.messages.at(-1),/請先完成「1｜教案基本資料」/);
 for(const custom of [false,true]){const themeApp=harness();themeApp.basics();themeApp.node('f-theme').value='';themeApp.node('f-theme-preset').value=custom?'__custom__':'';themeApp.run("requestAiSuggestion('warm')");themeApp.node('ai-basic-return').dispatchEvent({type:'click'});assert.equal(themeApp.node(custom?'f-theme':'f-theme-preset').focused,true,'Focus visible theme control')}
});
test('preparation has three independent accessible suggestions, initially gated with all later fields',()=>{
 for(const field of gated){const tag=html.match(new RegExp('<button\\b[^>]*data-ai-field="'+field+'"[^>]*>'))?.[0];assert.ok(tag,field+' button');assert.doesNotMatch(tag,/\sdisabled(?:\s|>|=)/);assert.match(tag,/aria-disabled="true"/);assert.match(tag,/aria-describedby="ai-basic-status"/)}
 assert.match(html,/<[^>]*id="ai-basic-status"[^>]*role="status"[^>]*aria-live="polite"/);
});
test('basic state requires six valid trimmed fields without changing manual submission rules',()=>{
 const app=harness();assert.equal(app.run('typeof getAiBasicState'),'function');
 assert.equal(app.run('getAiBasicState().ready'),false);assert.equal(app.run('getAiBasicState().missing.length'),6);
 app.basics();assert.equal(app.run('getAiBasicState().ready'),true);assert.equal(app.run('Object.keys(getAiBasicState().basics).length'),6);
 for(const id of ['f-title','f-category','f-theme','f-time','f-target','f-goal']){const old=app.node(id).value;for(const blank of ['',' ','\u3000',' \u3000 ']){app.node(id).value=blank;assert.equal(app.run('getAiBasicState().ready'),false,id)}app.node(id).value=old}
 for(const [id,invalid] of Object.entries({'f-title':['短','字'.repeat(121)],'f-category':['任意類別'],'f-theme':['字'.repeat(161)],'f-time':['0','601','1e2','1E2','1.0','+40','-1',' 40 '],'f-target':['字'.repeat(1001)],'f-goal':['字'.repeat(2001)]})){const old=app.node(id).value;for(const value of invalid){app.node(id).value=value;assert.equal(app.run('getAiBasicState().ready'),false,id+': '+value.slice(0,20))}app.node(id).value=old}
 app.node('f-title').value='😀😀';assert.equal(app.run('getAiBasicState().ready'),true,'Unicode character count');app.node('f-title').value='😀'.repeat(121);assert.equal(app.run('getAiBasicState().ready'),false);
 app.basics();for(const id of ['f-title','f-category','f-theme','f-time','f-target','f-goal']){app.node(id).validity.valid=false;assert.equal(app.run('getAiBasicState().ready'),false,id+' native validity');app.node(id).validity.valid=true}
});
test('gate refresh reacts to input, change and deferred non-canceled reset while preserving text and publishing lock',()=>{
 const app=harness();assert.equal(app.run('typeof refreshAiAssistUi'),'function');app.run('refreshAiAssistUi()');
 for(const field of gated){assert.equal(app.node('ai-'+field).disabled,false);assert.equal(app.node('ai-'+field).attrs['aria-disabled'],'true');}for(const field of ['title','goal'])assert.equal(app.node('ai-'+field).disabled,false);
 app.basics();app.node('f-goal').dispatchEvent({type:'input',bubbles:true});for(const field of gated)assert.equal(app.node('ai-'+field).disabled,false);
 app.node('f-main').value='手寫流程';app.node('f-theme').value='';app.node('f-theme').dispatchEvent({type:'change',bubbles:true});assert.equal(app.node('ai-main').disabled,false);assert.equal(app.node('ai-main').attrs['aria-disabled'],'true');assert.equal(app.node('f-main').value,'手寫流程');assert.match(app.node('ai-basic-status').textContent,/主題/);
 app.basics();app.run('guestPublishing=true;refreshAiAssistUi()');for(const button of app.buttons)assert.equal(button.disabled,true);
 app.run('guestPublishing=false;refreshAiAssistUi()');const canceled={type:'reset',defaultPrevented:false};app.node('lesson-form').dispatchEvent(canceled);canceled.defaultPrevented=true;app.flush();assert.equal(app.node('ai-main').disabled,false);
 app.node('lesson-form').dispatchEvent({type:'reset',defaultPrevented:false});app.node('f-title').value='';app.flush();assert.equal(app.node('ai-main').disabled,false);assert.equal(app.node('ai-main').attrs['aria-disabled'],'true');
});
