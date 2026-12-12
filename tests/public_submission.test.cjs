const {test}=require('node:test');
const assert=require('node:assert/strict');
let api;
try { api=require('../public-submission.js'); } catch(e) { if(e.code!=='MODULE_NOT_FOUND')throw e; }
const valid=()=>({title:'懷舊分享活動',category:'懷舊活動',goal:'邀請參與者用自己喜歡的方式分享。',main_steps:'準備圖片、邀請分享，依照意願調整。'});
test('anonymous public submission validates real lesson fields and rejects privilege fields',()=>{
 assert.ok(api,'免登入公開投稿模組尚未建立');
 assert.equal(api.validatePayload(valid()).title,'懷舊分享活動');
 assert.throws(()=>api.validatePayload({...valid(),created_by:'spoofed'}),/欄位/);
 assert.throws(()=>api.validatePayload({...valid(),status:'published'}),/欄位/);
 assert.throws(()=>api.validatePayload({...valid(),title:'<img src=x onerror=alert(1)>'}),/HTML/);
 assert.throws(()=>api.validatePayload({...valid(),category:'不存在的類別'}),/類別/);
 assert.throws(()=>api.validatePayload({...valid(),main_minutes:3}),/時間/);
 assert.throws(()=>api.validatePayload({...valid(),goal:''}),/活動目標/);
 assert.throws(()=>api.validatePayload({...valid(),main_steps:''}),/主要活動/);
 assert.throws(()=>api.validatePayload({...valid(),target:{nested:true}}),/文字/);
 assert.throws(()=>api.validatePayload({...valid(),materials:'字'.repeat(4000)}),/長度/);
 assert.throws(()=>api.validatePayload({...valid(),constructor:'unexpected'}),/欄位/);
});
test('guest identifier stays stable without browser storage and is not an Auth account',()=>{
 assert.ok(api?.getClientToken);
 const unavailable={getItem(){throw Error('storage blocked')},setItem(){throw Error('storage blocked')}};
 const token=api.getClientToken(unavailable);
 assert.match(token,/^[a-f0-9]{64}$/);
 assert.equal(api.getClientToken(unavailable),token);
});
test('one-time browser proof matches a real SHA-256 challenge and rejects malformed inputs',async()=>{
 assert.ok(api?.solveChallenge,'缺少一次性防灌水檢查');
 const challenge={id:'d855ad14-8b49-4e89-952e-e52acc21412d',salt:'b'.repeat(64),payload_hash:'c'.repeat(64),difficulty:4,expires_at:new Date(Date.now()+600000).toISOString()};
 const nonce=await api.solveChallenge(challenge);
 const {createHash}=require('node:crypto');
 assert.ok(createHash('sha256').update(`${challenge.id}:${challenge.salt}:${challenge.payload_hash}:${nonce}`).digest('hex').startsWith('0000'));
 await assert.rejects(()=>api.solveChallenge({...challenge,difficulty:20}),/驗證/);
 await assert.rejects(()=>api.solveChallenge({...challenge,expires_at:'2000-01-01T00:00:00Z'}),/逾時/);
});
test('publisher guards duplicate requests, confirms a public readback, and releases after failure',async()=>{
 assert.ok(api?.createPublisher,'缺少公開投稿送出流程');
 let release, calls=0, fail=false;
 const hold=new Promise(resolve=>release=resolve);
 const row={id:'d855ad14-8b49-4e89-952e-e52acc21412d',title:valid().title,lesson:valid()};
 const client={rpc:async name=>{calls++;if(name==='prepare_public_lesson'){await hold;if(fail)return {error:{message:'投稿太頻繁'}};return {data:{id:row.id}}}return {data:row}},from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:row})})})})};
 const publisher=api.createPublisher(client,{solve:async()=> 'valid-test-proof'});
 const first=publisher.publish(valid(),{clientToken:'a'.repeat(64)});
 await assert.rejects(()=>publisher.publish(valid(),{clientToken:'a'.repeat(64)}),/正在送出/);
 release();assert.equal((await first).id,row.id);assert.equal(calls,2);
 fail=true;await assert.rejects(()=>publisher.publish(valid(),{clientToken:'a'.repeat(64)}),/投稿太頻繁/);
 fail=false;assert.equal((await publisher.publish(valid(),{clientToken:'a'.repeat(64)})).id,row.id);
});
