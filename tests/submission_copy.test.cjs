const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const html=readFileSync(join(__dirname,'../index.html'),'utf8');

function extract(start,end){const a=html.indexOf(start),b=html.indexOf(end,a);assert.ok(a>=0&&b>a,start);return html.slice(a,b)}
function sourceLine(prefix){const line=html.split(/\r?\n/).find(x=>x.startsWith(prefix));assert.ok(line,prefix);return line}

test('initial submission note is configuration-neutral and preserves private unscanned attachment warning',()=>{
 const note=html.match(/<p\b[^>]*id="write-feature-note"[^>]*>([^<]*)<\/p>/)?.[1];
 assert.ok(note,'Initial attachment status note must exist');
 assert.doesNotMatch(note,/尚未開放|僅供瀏覽|公開瀏覽版/,'Initial HTML must not claim all submissions and attachments are closed');
 assert.match(note,/依.*設定/);assert.match(note,/私有保存/);assert.match(note,/未掃描/);
});

function authHarness(publicEnabled){
 const nodes=new Map(),messages=[];
 function node(id){if(!nodes.has(id))nodes.set(id,{textContent:'',title:'',disabled:false,classList:{toggle(){}},handlers:{},addEventListener(event,handler){this.handlers[event]=handler}});return nodes.get(id)}
 const ctx=vm.createContext({document:{getElementById:node},submissionsEnabled:false,publicSubmissionsEnabled:publicEnabled,supabaseClient:null,toast:message=>messages.push(message),refreshPublicSubmissionUi(){},refreshAdminStatus:async()=>{},loadSharedLessons:async()=>{}});
 vm.runInContext([
  sourceLine('if(!submissionsEnabled){'),
  extract('function openAuthDialog(){','\nfunction rowToLesson('),
  sourceLine('async function updateAuthState('),
  sourceLine('async function signInWithGoogle('),
  sourceLine("document.getElementById('lesson-form').addEventListener('submit',"),
 ].join('\n'),ctx);
 return {node,messages,run:code=>vm.runInContext(code,ctx)};
}

test('disabled Google login copy stays specific and never declares the independent guest path closed',async()=>{
 for(const publicEnabled of [false,true]){
  const app=authHarness(publicEnabled),button=app.node('auth-open');
  assert.match(button.textContent,/Google/);assert.match(button.title,/Google/);
  assert.doesNotMatch(button.title,/公開.*瀏覽|投稿[／與]附件.*尚未開放/);
  assert.equal(button.disabled,true);assert.equal(app.node('auth-google').disabled,true);
  await app.run('updateAuthState(null)');
  assert.match(button.textContent,/Google/);assert.match(button.title,/Google/);
  app.run('openAuthDialog()');assert.match(app.messages.at(-1),/Google.*未啟用/);
  assert.doesNotMatch(app.messages.at(-1),/僅供瀏覽|投稿與附件功能尚未開放/);
  await app.run('signInWithGoogle()');assert.match(app.node('auth-message').textContent,/Google.*未啟用/);
 }
});

test('when both submission paths are disabled the submit fallback states only that submissions are disabled',async()=>{
 const app=authHarness(false);let prevented=false;
 await app.node('lesson-form').handlers.submit({preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(app.messages.length,1);
 assert.match(app.messages[0],/目前未啟用投稿功能/);assert.doesNotMatch(app.messages[0],/公開版僅供瀏覽|附件功能尚未開放/);
});
