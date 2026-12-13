const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=readFileSync(path.join(__dirname,'../index.html'),'utf8');

function harness(){
 const nodes=new Map(),routes=[];
 class Element{
  constructor(id){this.id=id;this.disabled=false;this.style={};this.dataset={};this.attrs={};this.handlers={};this.textContent='';this.value='';this._html='';const classes=new Set();this.classList={add:(...xs)=>xs.forEach(x=>classes.add(x)),remove:(...xs)=>xs.forEach(x=>classes.delete(x)),contains:x=>classes.has(x),toggle:(x,on)=>{const next=on===undefined?!classes.has(x):on;next?classes.add(x):classes.delete(x);return next}}}
  set innerHTML(value){this._html=value;if(this.id==='quiz-options')for(const option of options){option.disabled=false;option.classList.remove('correct','incorrect');option.handlers={}}}
  get innerHTML(){return this._html}
  setAttribute(key,value){this.attrs[key]=String(value)}
  removeAttribute(key){delete this.attrs[key]}
  addEventListener(event,handler){this.handlers[event]=handler}
  click(){if(!this.disabled)this.handlers.click?.()}
 }
 const node=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id)};
 const guides=Array.from({length:4},(_,i)=>{const e=node('guide-tab-'+i);e.dataset.manualStep=String(i);return e});
 const plans=Array.from({length:5},(_,i)=>{const e=node('plan-tab-'+i);e.dataset.planStep=String(i);return e});
 const options=Array.from({length:3},(_,i)=>{const e=node('quiz-option-'+i);e.dataset.quizOption=String(i);return e});
 const views=['home','manual','library','detail','create','review'].map(id=>node('view-'+id));
 const navs=['home','manual','library','create'].map(view=>{const e=node('nav-'+view);e.dataset.view=view;return e});
 const shortcuts=['manual','library','create'].map(view=>{const e=node('home-'+view);e.dataset.go=view;return e});
 const selectors={'[data-manual-step]':guides,'[data-plan-step]':plans,'[data-quiz-option]':options,'.view':views,'.nav button':navs,'[data-view]':navs,'[data-go]':shortcuts};
 const document={getElementById:node,querySelector:node,querySelectorAll:s=>selectors[s]||[]};
 const ctx=vm.createContext({document,current:'manual',names:{manual:'新手手冊',home:'首頁',create:'新增教案'},window:{scrollTo(){}},isLessonAdmin:false,renderLibrary(){},renderReviewQueue(){}});
 const start=html.indexOf('const guideSteps=['),end=html.indexOf('\nrenderGuide(0);renderPlan(0);renderHome();renderLibrary();',start);
 assert.ok(start>=0&&end>start);
 const escape=html.split(/\r?\n/).find(line=>line.startsWith('function esc('));
 vm.runInContext(escape+'\n'+html.slice(start,end),ctx);
 const router=html.split(/\r?\n/).find(line=>line.startsWith('function go('));
 const entryWiring=html.split(/\r?\n/).find(line=>line.startsWith("document.querySelectorAll('[data-view]')"));
 assert.ok(router&&entryWiring);vm.runInContext(router,ctx);
 const productionGo=ctx.go;ctx.go=route=>{routes.push(route);return productionGo(route)};
 vm.runInContext(entryWiring,ctx);node('view-manual').classList.add('active');
 for(const id of ['manual-quiz','manual-quiz-complete','manual-planning'])node(id).classList.add('hide');
 const run=source=>vm.runInContext(source,ctx);
 run('renderGuide(0);renderPlan(0)');
 function completePractice(){
  run('renderGuide(3)');node('manual-next').click();
  for(let i=0;i<run('quizQuestions.length');i++){
   const correct=run(`quizQuestions[${i}].answer`);options[i===0?(correct+1)%options.length:correct].click();node('quiz-next').click();
  }
  assert.equal(node('manual-quiz-complete').classList.contains('hide'),false,'Prerequisite: actual quiz flow must reach its result');
 }
 return {node,run,routes,plans,options,completePractice};
}

test('planning first-step previous returns to existing practice result without resetting score or answers',()=>{
 const app=harness();app.completePractice();
 const before=app.run('JSON.stringify({quizIndex,quizScore,quizAnswered})');
 app.node('to-planning').click();
 assert.equal(app.node('manual-planning').classList.contains('hide'),false);
 assert.equal(app.run('planIndex'),0);
 assert.equal(app.node('plan-prev').disabled,false,'First-step previous must allow returning to the previous chapter');
 assert.match(app.node('plan-prev').textContent,/回練習結果/);
 app.node('plan-prev').click();
 assert.equal(app.node('manual-planning').classList.contains('hide'),true);
 assert.equal(app.node('manual-quiz-complete').classList.contains('hide'),false);
 assert.equal(app.node('manual-facilitation').classList.contains('hide'),true);
 assert.equal(app.node('manual-quiz').classList.contains('hide'),true);
 assert.equal(app.run('JSON.stringify({quizIndex,quizScore,quizAnswered})'),before);
 app.node('to-planning').click();
 assert.equal(app.run('planIndex'),0);
 assert.equal(app.node('manual-planning').classList.contains('hide'),false);
});

test('reality orientation is consistent across opening lesson, planning, persistent form hint and demo draft',()=>{
 const app=harness();
 const step=app.run('guideSteps[1]');
 const guidance=[step.title,step.copy,...step.items].join(' ');
 assert.match(guidance,/現實導向/,'Opening lesson needs explicit orientation guidance');
 for(const pattern of [/介紹自己|人物/,/日期/,/星期/,/場所|地點/,/活動/,/不考問/,/不要求.*答對/])assert.match(guidance,pattern);
 const planning=app.run('planSteps[3]');
 assert.match([planning.copy,...planning.items].join(' '),/現實導向/);
 const warm=html.match(/<textarea\b[^>]*id="f-warm"[^>]*>/)?.[0];
 assert.ok(warm);assert.match(warm,/aria-describedby="warm-orientation-hint"/);
 const hint=html.match(/<p\b[^>]*id="warm-orientation-hint"[^>]*>([^<]*)<\/p>/)?.[1];
 assert.ok(hint);for(const pattern of [/現實導向/,/日期/,/星期/,/場所|地點/,/不考問/])assert.match(hint,pattern);
 const draft=html.split(/\r?\n/).find(line=>line.startsWith('function aiDraft('));
 assert.ok(draft);
 const context=vm.createContext({document:{getElementById:id=>({value:({'f-theme':'節慶活動','f-category':'懷舊活動','f-title':'分享時光'})[id]||''})}});
 vm.runInContext(draft,context);const opening=vm.runInContext("aiDraft('warm')",context);
 for(const pattern of [/現實導向/,/日期/,/星期/,/場所|地點/,/不考問/,/不要求.*答對/,/節慶活動/])assert.match(opening,pattern);
});

test('ordinary planning previous and last-step create navigation remain unchanged',()=>{
 const app=harness();app.completePractice();app.node('to-planning').click();
 for(let step=1;step<5;step++){
  app.run(`renderPlan(${step})`);assert.equal(app.node('plan-prev').textContent,'← 上一步');
  app.node('plan-prev').click();assert.equal(app.run('planIndex'),step-1);
  assert.equal(app.node('manual-planning').classList.contains('hide'),false);
 }
 app.run('renderPlan(4)');app.node('plan-next').click();assert.deepEqual(app.routes,['create']);
});

test('planning can return through practice results to activity teaching without resetting completed answers',()=>{
 const app=harness();app.completePractice();
 const before=app.run('JSON.stringify({quizIndex,quizScore,quizAnswered})');
 app.node('to-planning').click();app.node('plan-prev').click();
 assert.ok(/<button\b[^>]*id="quiz-result-back"/.test(html),'Practice result needs its own route back to activity teaching');
 app.node('quiz-result-back').click();
 for(const id of ['manual-quiz','manual-quiz-complete','manual-planning'])assert.equal(app.node(id).classList.contains('hide'),true,id);
 assert.equal(app.node('manual-facilitation').classList.contains('hide'),false);
 assert.equal(app.run('guideIndex'),app.run('guideSteps.length-1'));
 assert.equal(app.run('JSON.stringify({quizIndex,quizScore,quizAnswered})'),before);
 app.node('manual-prev').click();assert.equal(app.run('guideIndex'),app.run('guideSteps.length-2'));
});

test('every sidebar and homepage manual entry starts a clean activity tutorial without touching a lesson draft',()=>{
 for(const entry of ['nav-manual','home-manual'])for(const stage of ['guide','quiz','results','planning']){
  const app=harness();app.completePractice();
  if(stage==='guide'){app.node('quiz-result-back').click();app.run('renderGuide(2)')}
  if(stage==='quiz'){app.run('openQuiz()');app.options[0].click()}
  if(stage==='planning'){app.node('to-planning').click();app.run('renderPlan(2)')}
  app.node('f-warm').value='必須保留的教案草稿';
  app.node('nav-home').click();app.node(entry).click();
  assert.equal(app.run('guideIndex'),0,entry+' from '+stage);
  assert.equal(app.run('current'),'manual');
  assert.equal(app.node('manual-facilitation').classList.contains('hide'),false);
  for(const id of ['manual-quiz','manual-quiz-complete','manual-planning'])assert.equal(app.node(id).classList.contains('hide'),true,id);
  assert.equal(app.run('quizScore'),0);assert.equal(app.run('quizIndex'),0);assert.equal(app.run('quizAnswered'),false);assert.equal(app.run('planIndex'),0);
  assert.equal(app.node('manual-count').textContent,'1 / 4');assert.equal(app.node('manual-prev').disabled,true);
  assert.equal(app.node('f-warm').value,'必須保留的教案草稿');
 }
 const app=harness();app.completePractice();app.node('to-planning').click();app.node('nav-manual').click();
 assert.equal(app.node('manual-facilitation').classList.contains('hide'),false);
 assert.equal(app.node('manual-planning').classList.contains('hide'),true);assert.equal(app.run('guideIndex'),0);assert.equal(app.run('quizScore'),0);
});
