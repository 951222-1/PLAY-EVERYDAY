const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const html=readFileSync(join(__dirname,'../index.html'),'utf8');

function harness(initial=''){
 const select=html.match(/<select\b[^>]*id="f-theme-preset"[^>]*>([\s\S]*?)<\/select>/);
 assert.ok(select,'Theme needs a real native grouped select');
 const nodes=new Map(),timers=[];
 function node(id){
  if(!nodes.has(id)){
   const classes=new Set(id==='theme-custom-field'?['hide']:[]);
   nodes.set(id,{value:id==='f-theme'?initial:'',required:false,handlers:{},classList:{contains:c=>classes.has(c),toggle(c,on){if(on===undefined)on=!classes.has(c);if(on)classes.add(c);else classes.delete(c)}},addEventListener(type,fn){(this.handlers[type]??=[]).push(fn)},emit(type,event={}){for(const fn of this.handlers[type]||[])fn(event)}});
  }
  return nodes.get(id);
 }
 node('f-theme-preset').options=[...select[1].matchAll(/<option\b[^>]*value="([^"]*)"/g)].map(m=>({value:m[1]}));
 const ctx=vm.createContext({document:{getElementById:node},setTimeout:fn=>timers.push(fn)});
 const start=html.indexOf('const themePresetSelect='),end=html.indexOf('const guideSteps=[',start);
 assert.ok(start>=0&&end>start,'Theme controller must exist');vm.runInContext(html.slice(start,end),ctx);
 return {node,ctx,run:source=>vm.runInContext(source,ctx),flush(){while(timers.length)timers.shift()()}};
}

test('grouped theme presets update the existing canonical theme field without changing activity categories',()=>{
 const app=harness(),menu=app.node('f-theme-preset');
 const groups=[...html.match(/<select\b[^>]*id="f-theme-preset"[^>]*>([\s\S]*?)<\/select>/)[1].matchAll(/<optgroup\b[^>]*label="([^"]*)"/g)].map(m=>m[1]);
 assert.deepEqual(groups,['台灣傳統節慶','國外節慶','家庭與紀念日','生活與回憶']);
 assert.equal(menu.value,'');
 menu.value='中秋節';menu.emit('change');
 assert.equal(app.node('f-theme').value,'中秋節');
 assert.equal(app.node('theme-custom-field').classList.contains('hide'),true);
 assert.equal(app.node('f-theme').required,false);
 assert.ok(/<input\b[^>]*id="f-theme"[^>]*name="theme"/.test(html),'Keep existing form and AI theme contract');
 const category=html.match(/<select\b[^>]*id="f-category"[^>]*>([\s\S]*?)<\/select>/)[1];
 assert.deepEqual([...category.matchAll(/<option>([^<]+)<\/option>/g)].map(m=>m[1]),['懷舊活動','體適能/運動','手工藝/藝術','認知訓練','音樂活動','園藝活動','社交/團康']);
});

test('other theme exposes an empty required text field and retains its draft when toggling presets',()=>{
 const app=harness(),menu=app.node('f-theme-preset'),field=app.node('f-theme');
 menu.value='__custom__';menu.emit('change');
 assert.equal(field.value,'','Never save the custom-choice sentinel as the theme');
 assert.equal(field.required,true);assert.equal(app.node('theme-custom-field').classList.contains('hide'),false);
 field.value='港邊的童年故事';field.emit('input');
 menu.value='端午節';menu.emit('change');assert.equal(field.value,'端午節');assert.equal(field.required,false);
 menu.value='__custom__';menu.emit('change');assert.equal(field.value,'港邊的童年故事');assert.equal(field.required,true);
 menu.value='';menu.emit('change');assert.equal(field.value,'');assert.equal(field.required,false);
 assert.equal(app.node('theme-custom-field').classList.contains('hide'),true);
});

test('custom themes require a non-whitespace character without rewriting valid drafts',()=>{
 const input=html.match(/<input\b[^>]*id="f-theme"[^>]*>/)[0],pattern=input.match(/\bpattern="([^"]*)"/);
 assert.ok(pattern,'The canonical theme input needs a native non-whitespace constraint');
 const constraint=new RegExp('^(?:'+pattern[1]+')$','v');
 for(const blank of ['   ','\u3000\u3000',' \t\u3000 '])assert.equal(constraint.test(blank),false,JSON.stringify(blank));
 for(const text of ['故事',' \u3000港邊的童年故事\u3000 ','\u2028港邊故事\u2029']){
  assert.equal(constraint.test(text),true);
  const app=harness(),menu=app.node('f-theme-preset'),field=app.node('f-theme');
  menu.value='__custom__';menu.emit('change');field.value=text;field.emit('input');
  menu.value='中秋節';menu.emit('change');menu.value='__custom__';menu.emit('change');
  assert.equal(field.value,text,'Keep nonblank custom text exactly as entered');
 }
});

test('existing themes outside the preset catalog remain editable and are not replaced or discarded',()=>{
 const original='海港老照片與家鄉記憶',app=harness(original),menu=app.node('f-theme-preset');
 assert.equal(menu.value,'__custom__');assert.equal(app.node('f-theme').value,original);
 assert.equal(app.node('theme-custom-field').classList.contains('hide'),false);assert.equal(app.node('f-theme').required,true);
 menu.value='聖誕節';menu.emit('change');menu.value='__custom__';menu.emit('change');
 assert.equal(app.node('f-theme').value,original);
 const preset=harness('中秋節');assert.equal(preset.node('f-theme-preset').value,'中秋節');assert.equal(preset.node('f-theme').value,'中秋節');
});

test('production draft restoration synchronizes preset and legacy custom themes without losing other fields',()=>{
 for(const theme of ['中秋節','以前保存的廟口活動']){
  const app=harness();let stored=JSON.stringify({fields:{theme,title:'保留原教案名稱'},hadFiles:false}),gateRefreshes=0;
  // This unit isolates the theme controller; AI gate integration executes its
  // actual production implementation in ai_assist.test.cjs.
  app.ctx.refreshAiAssistUi=()=>gateRefreshes++;
  app.ctx.sessionStorage={getItem:()=>stored,removeItem(){stored=null}};
  app.node('lesson-form').elements={namedItem:name=>app.node(name==='theme'?'f-theme':'f-title')};
  const restore=html.split(/\r?\n/).find(line=>line.startsWith('function restoreFormDraft('));assert.ok(restore);
  app.run(restore);app.run('restoreFormDraft()');
  assert.equal(app.node('f-theme-preset').value,theme==='中秋節'?theme:'__custom__');
  assert.equal(app.node('f-theme').value,theme);assert.equal(app.node('f-title').value,'保留原教案名稱');assert.equal(stored,null);assert.equal(gateRefreshes,1);
 }
});

test('native form reset clears the visible custom state and its remembered text',()=>{
 const app=harness(),menu=app.node('f-theme-preset'),field=app.node('f-theme');
 menu.value='__custom__';menu.emit('change');field.value='應在重設時清除的主題';field.emit('input');
 app.node('lesson-form').emit('reset',{defaultPrevented:false});
 field.value='';menu.value='';app.flush();
 assert.equal(app.node('theme-custom-field').classList.contains('hide'),true);assert.equal(field.required,false);
 assert.equal(menu.value,'');menu.value='__custom__';menu.emit('change');assert.equal(field.value,'');
});

test('a canceled reset preserves the custom choice and its draft even when cancellation happens after dispatch',()=>{
 const app=harness(),menu=app.node('f-theme-preset'),field=app.node('f-theme');
 menu.value='__custom__';menu.emit('change');field.value='送出期間必須保留';field.emit('input');
 const event={defaultPrevented:false};app.node('lesson-form').emit('reset',event);event.defaultPrevented=true;app.flush();
 assert.equal(menu.value,'__custom__');assert.equal(field.value,'送出期間必須保留');assert.equal(field.required,true);
 assert.equal(app.node('theme-custom-field').classList.contains('hide'),false);
 menu.value='春節';menu.emit('change');menu.value='__custom__';menu.emit('change');assert.equal(field.value,'送出期間必須保留');
});

test('preset options are unique plain theme names and preserve an optional empty choice',()=>{
 const app=harness(),values=app.node('f-theme-preset').options.map(x=>x.value);
 assert.equal(new Set(values).size,values.length);assert.equal(values[0],'');assert.equal(values.at(-1),'__custom__');
 for(const name of ['春節','元宵節','中秋節','重陽節','冬至','萬聖節','聖誕節','母親節','童年回憶'])assert.ok(values.includes(name),name);
 assert.equal(app.node('f-theme').value,'');assert.equal(app.node('f-theme').required,false);
 assert.ok(/<label for="f-theme-preset">主題性<\/label>/.test(html));
 assert.ok(/<label for="f-theme">自訂主題/.test(html));
});
