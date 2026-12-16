const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');

const html=readFileSync(join(__dirname,'../index.html'),'utf8');
const seedSource=html.match(/\bconst seed=\[([\s\S]*?)\n\];/);
assert.ok(seedSource,'Read the actual built-in lesson catalog');
const seed=JSON.parse(vm.runInNewContext(`${seedSource[0]}\nJSON.stringify(seed)`,Object.create(null),{timeout:1000}));
const categoryMarkup=html.match(/<select id="f-category"[^>]*>([\s\S]*?)<\/select>/);
assert.ok(categoryMarkup,'The original create-form category selector still exists');
const categories=[...categoryMarkup[1].matchAll(/<option>([^<]+)<\/option>/g)].map(m=>m[1]);
const original=[['rhythm','節奏踏步操'],['memory','我的童年回憶'],['music','音樂猜猜樂']];
const additions=seed.slice(original.length);

function minutes(text){
  assert.match(text,/^[1-9]\d* 分鐘$/);
  return Number(text.split(' ')[0]);
}

test('the seven existing category names each have two built-in demonstration lessons',()=>{
  assert.deepEqual(categories,['懷舊活動','體適能/運動','手工藝/藝術','認知訓練','音樂活動','園藝活動','社交/團康']);
  assert.deepEqual(categories.map(category=>[category,seed.filter(x=>x.category===category).length]),categories.map(category=>[category,2]));
  assert.equal(seed.length,14);
  assert.ok(seed.every(x=>categories.includes(x.category)&&x.demo===true&&!x.guest&&!x.localOnly&&x.fileCount===undefined),'Built-in plans are not guest uploads or local drafts');
});

test('existing demo IDs and titles are retained and all new example IDs and titles are distinct',()=>{
  assert.deepEqual(seed.slice(0,original.length).map(({id,title})=>[id,title]),original);
  assert.equal(additions.length,11);
  assert.equal(new Set(seed.map(x=>x.id)).size,seed.length);
  assert.equal(new Set(seed.map(x=>x.title)).size,seed.length);
  for(const lesson of additions)assert.match(lesson.id,/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

test('new examples provide complete facilitation, accessible adaptations and post-activity observation',()=>{
  assert.equal(additions.length,11);
  for(const x of additions){
    for(const field of ['title','category','theme','target','goal','materials','prep','safety','warm','main','close','adjust','review','source']){
      assert.ok(typeof x[field]==='string'&&x[field].trim().length>0,`${x.id}: ${field}`);
    }
    assert.match(x.warm,/日期.*地點/,`${x.id}: starts with a brief orientation, not a quiz`);
    assert.match(x.source,/^PLAY EVERYDAY 自編示範/,`${x.id}: disclose original demonstration provenance`);
  }
});

test('gardening demos meet the materials and no-tasting contract',()=>{
  const herb=seed.find(x=>x.id==='herb-observation-notes');
  const potted=seed.find(x=>x.id==='potted-plant-care-team');
  assert.ok(herb&&potted,'Both gardening demos exist');

  const listsColorCard=herb.materials.includes('色卡');
  const pointsToPhoto=herb.materials.includes('照片')&&/(?<!不)可(?:直接)?指(?:向|著)?照片/u.test(herb.adjust);
  const pointsToColorCard=listsColorCard&&/(?<!不)可(?:直接)?指[^，。；或]*色卡/u.test(herb.adjust);
  const violations=[];
  if(herb.adjust.includes('色卡')&&!listsColorCard)violations.push(`${herb.id}: list any color card mentioned in adjust under materials`);
  if(!pointsToPhoto&&!pointsToColorCard)violations.push(`${herb.id}: offer pointing to a listed photo or color card`);
  for(const x of [herb,potted]){
    if(!/不試吃|植物不入口/u.test(x.safety))violations.push(`${x.id}: safety must explicitly forbid tasting`);
  }
  assert.deepEqual(violations,[]);
});

test('displayed lesson durations and each new stage breakdown add up exactly',()=>{
  assert.equal(additions.length,11);
  for(const x of seed){
    assert.ok(Number.isInteger(x.duration)&&x.duration>0,x.id);
    assert.equal(minutes(x.warmTime)+minutes(x.mainTime)+minutes(x.closeTime),x.duration,x.id);
  }
  for(const x of additions){
    for(const stage of ['warm','main','close']){
      const blocks=[...x[stage].matchAll(/（([1-9]\d*) 分鐘）/gu)].map(m=>Number(m[1]));
      assert.ok(blocks.length>=2,`${x.id}: ${stage} has concrete timed steps`);
      assert.equal(blocks.reduce((total,n)=>total+n,0),minutes(x[stage+'Time']),`${x.id}: ${stage} minutes`);
    }
  }
});
