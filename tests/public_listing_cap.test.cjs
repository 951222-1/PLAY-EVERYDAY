const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

// Execute production functions, not a reimplementation. Only DB transport and DOM
// are mocked; this sandbox has no fetch, Supabase SDK, or live network access.
const html=readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
function sourceBetween(start,end){
  const first=html.indexOf(start),last=html.indexOf(end,first);
  assert.ok(first>=0&&last>first,`Missing production source: ${start}`);
  return html.slice(first,last);
}
function sourceLine(name){
  const line=html.split(/\r?\n/).find(line=>line.startsWith(`function ${name}(`));
  assert.ok(line,`Missing production function: ${name}`);
  return line;
}
const production=[
  sourceLine('rowToLesson'),
  sourceBetween('let sharedGuestLessons=','async function refreshAdminStatus('),
  ...['statusTag','lessonCard','renderHome','renderLibrary','esc'].map(sourceLine)
].join('\n');

function harness(count){
  let rows=[],guestErrorAt=null,legacyError=null;
  const calls=[],nodes=new Map();
  function node(id){
    if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',innerHTML:''});
    return nodes.get(id);
  }
  const legacyRow={id:'legacy',title:'Legacy lesson',category:'音樂活動'};
  const demo={id:'demo',title:'Demo lesson',category:'音樂活動',demo:true};
  const local={id:'local',title:'Local draft',category:'音樂活動',localOnly:true};
  // Explicit, read-only mocked DB transport, with the production query shape.
  const supabaseClient={from(table){
    assert.ok(['lesson_plans','community_lessons'].includes(table),'Unexpected DB access');
    return {select(columns){
      assert.equal(columns,'*');
      const orders=[];
      const query={
        order(column,options){
          orders.push([column,options.ascending]);
          if(table==='lesson_plans')return Promise.resolve({data:[legacyRow],error:legacyError});
          return query;
        },
        async range(start,end){
          assert.equal(table,'community_lessons');
          assert.deepEqual(orders,[['created_at',false],['id',false]]);
          assert.equal(end-start+1,500);
          assert.ok(start>=0&&end<10000,'Public listing must remain bounded');
          calls.push([start,end]);
          return start===guestErrorAt?{data:null,error:{message:'Mock database unavailable'}}:{data:rows.slice(start,end+1),error:null};
        }
      };
      return query;
    }};
  }};
  const context=vm.createContext({
    supabaseClient,publicSubmissionsEnabled:true,seed:[demo],saved:()=>[local],
    lessons:[],current:'library',isLessonAdmin:false,
    document:{getElementById:node,querySelectorAll:()=>[]}
  });
  vm.runInContext(production,context,{filename:'index.html:public-listing'});
  function setCount(total){
    rows=Array.from({length:total},(_,index)=>({
      id:`guest-${String(total-index).padStart(5,'0')}`,
      created_at:'2026-12-12T00:00:00Z',
      lesson:{title:index===total-1?'Oldest public lesson':`Public lesson ${total-index}`,category:'懷舊活動',goal:'Public activity'}
    }));
    calls.length=0;
  }
  setCount(count);
  return {
    node,calls,setCount,
    failGuestAt(offset){guestErrorAt=offset;},
    failLegacy(){legacyError={message:'Mock legacy database unavailable'};},
    load:()=>vm.runInContext('loadSharedLessons()',context),
    render:()=>vm.runInContext('renderLibrary()',context),
    state:()=>JSON.parse(vm.runInContext('JSON.stringify({guestIds:sharedGuestLessons.map(x=>x.id),lessonIds:lessons.map(x=>x.id),truncated:typeof sharedGuestLessonsTruncated!=="undefined"&&sharedGuestLessonsTruncated})',context))
  };
}
const cappedScope=/公開投稿僅載入最新 10,000 份.*搜尋與篩選僅限已載入教案.*可能未包含較早投稿/;

for(const total of [9999,10000,10001]){
  test(`production public loader retains latest bounded rows from ${total} mocked DB rows`,async()=>{
    const app=harness(total);
    await app.load();
    const state=app.state(),expected=Math.min(total,10000);
    assert.equal(state.guestIds.length,expected,'A full final page must not discard fetched public rows');
    assert.equal(state.guestIds[0],`guest-${String(total).padStart(5,'0')}`);
    assert.equal(state.guestIds.at(-1),`guest-${String(total-expected+1).padStart(5,'0')}`);
    assert.equal(state.lessonIds.length,expected+3,'Legacy, demo and local lessons remain visible');
    assert.equal(app.calls.length,20);
    assert.deepEqual(app.calls.at(-1),[9500,9999]);
    assert.match(app.node('result-count').textContent,new RegExp(`^${expected+3} 份教案`));
    assert.equal(state.truncated,total>=10000);
    if(total>=10000){
      assert.match(app.node('cloud-status').textContent,/公開投稿僅載入最新 10,000 份/);
      assert.doesNotMatch(app.node('cloud-status').textContent,/暫不可用/,'Cap is not a database error');
      assert.match(app.node('result-count').textContent,cappedScope);
      // A no-match search (including an older excluded post) must still disclose scope.
      app.node('search').value=total===10001?'Oldest public lesson':'not-found';
      app.render();
      assert.match(app.node('result-count').textContent,/^0 份教案/);
      assert.match(app.node('result-count').textContent,cappedScope);
      app.node('search').value='';app.node('category').value='音樂活動';app.render();
      assert.match(app.node('result-count').textContent,/^3 份教案/);
      assert.match(app.node('result-count').textContent,cappedScope);
    }else{
      assert.equal(app.node('cloud-status').textContent,'共用資料庫');
      assert.equal(app.node('result-count').textContent,'10002 份教案');
    }
  });
}

test('a smaller successful refresh clears capped state and scope notices',async()=>{
  const app=harness(10001);
  await app.load();
  assert.match(app.node('result-count').textContent,cappedScope);
  app.setCount(7);
  await app.load();
  assert.equal(app.state().guestIds.length,7);
  assert.equal(app.state().truncated,false);
  assert.equal(app.node('cloud-status').textContent,'共用資料庫');
  assert.equal(app.node('result-count').textContent,'10 份教案');
  assert.deepEqual(app.calls,[[0,499]]);
});

test('database errors preserve the last successful capped cache and scope',async()=>{
  const app=harness(10001);
  await app.load();
  const cached=app.state();
  assert.equal(cached.guestIds.length,10000);
  app.setCount(600);app.failGuestAt(500);app.failLegacy();
  await app.load();
  assert.deepEqual(app.state(),cached,'Failed refresh must not replace cache with a partial response');
  assert.match(app.node('cloud-status').textContent,/部分共用資料暫不可用/);
  assert.match(app.node('result-count').textContent,cappedScope);
});

test('database errors preserve a smaller successful cache without adding capped scope',async()=>{
  const app=harness(7);
  await app.load();
  const cached=app.state();
  app.setCount(600);app.failGuestAt(500);
  await app.load();
  assert.deepEqual(app.state(),cached);
  assert.equal(app.node('cloud-status').textContent,'部分共用資料暫不可用');
  assert.equal(app.node('result-count').textContent,'10 份教案');
});
