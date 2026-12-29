import {build} from 'esbuild';
import assert from 'node:assert/strict';

const bundle=await build({entryPoints:['lib/public-calendar.ts'],bundle:true,write:false,platform:'node',format:'esm'});
const {calendarSnapshot,dashboardCalendar}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const day={day:'2026-12-12',tokens:100,billing:{usdPico:'100',pricedTokens:100,cnyPico:'0'},usage:{input:90,output:10},extra:'discard'};
const payload=JSON.stringify({days:[day],coverage:[],extra:'discard'});
const base=calendarSnapshot(payload);
assert.equal(calendarSnapshot(payload),base);
const first=dashboardCalendar(base,{rate:'7.100000'});
assert.equal(first.days[0].billing.cnyPico,'710');
assert.equal(dashboardCalendar(base,{rate:'7.100000',stale:true}),first);
assert.doesNotMatch(JSON.stringify([first,base]),/discard/);
const updated=dashboardCalendar(base,{rate:'7.200000'});
assert.equal(updated.days[0].billing.cnyPico,'720');
assert.equal(first.days[0].billing.cnyPico,'710');
assert.equal(base.days[0].billing.cnyPico,'0');
assert.equal(dashboardCalendar(base,{rate:null}).days[0].billing.cnyTokens,0);
assert.equal(calendarSnapshot(payload.replace('"tokens":100','"tokens":150')).days[0].tokens,150);
assert.deepEqual(calendarSnapshot().days,[]);
assert.throws(()=>calendarSnapshot('{'));
assert.deepEqual(calendarSnapshot().days,[]);
console.log('PASS: sanitized calendar reuse, rate changes, independent billing and empty snapshot invalidation');

// An old snapshot can carry a valid key with an obsolete, non-numeric value.
const legacy=calendarSnapshot(JSON.stringify({
 days:[
  {...day,tasks:['discard'],hours:[{value:'discard'}],billing:{...day.billing,usdPico:'discard'}},
  {...day,day:'2026-12-13',usage:{...day.usage,reasoning:{value:'discard'}},projectsIncomplete:'discard'},
  {...day,day:'2026-12-14',billing:{...day.billing,extra:'discard'},usage:{...day.usage,extra:'discard'}},
  {...day,day:'2026-02-30'}, {...day,day:'2026-12-16',tokens:'discard'},null
 ],
 coverage:[{start:day.day,end:'discard'},null,{start:day.day,end:day.day,extra:'discard'}],
 periods:[{key:'recent:'+day.day,tasks:1,projects:1,extra:'discard'},{key:'month:2026-99',tasks:1,projects:1},{key:'discard',tasks:1,projects:1}],
 totals:{tasks:1,projects:'discard',tasksIncomplete:false,projectsIncomplete:false}
}));
assert.deepEqual(legacy.days.map(d=>d.day),[day.day,'2026-12-13','2026-12-14']);
assert.equal(legacy.days[0].billing,undefined);
assert.equal(legacy.days[1].usage,undefined);
assert.deepEqual(legacy.days[2].billing,{...day.billing,unpricedTokens:0,cnyTokens:0});
assert.deepEqual(legacy.days[2].usage,{...day.usage,cached:null,reasoning:null});
assert.equal(legacy.totals,undefined);
assert.deepEqual(legacy.coverage,[{start:day.day,end:day.day}]);
assert.deepEqual(legacy.periods,[{key:'recent:'+day.day,tasks:1,projects:1}]);
assert.doesNotMatch(JSON.stringify([legacy,dashboardCalendar(legacy,{rate:'7.100000'})]),/discard/);
console.log('PASS: legacy field types, valid calendar dates and nested projection for both SSR and API');

const model={name:'gpt-6-astra',tokens:100,usdPico:'100',unpricedTokens:0};
const project=models=>dashboardCalendar(calendarSnapshot(JSON.stringify({days:[{...day,models}]})),{rate:'7.100000'}).days[0].models;
assert.deepEqual(project([model]),[{name:model.name,tokens:100,unpricedTokens:0,cnyPico:'710'}]);
for(const bad of [{device:'private'},{name:0},{name:' '},{name:'<tag>'},{tokens:99},{usdPico:'101'},{unpricedTokens:1}]){
 assert.equal(project([{...model,...bad}]),undefined);
}

const schema=await build({entryPoints:['lib/calendar-schema.ts'],bundle:true,write:false,platform:'node',format:'esm'});
const {validDisplayModels}=await import('data:text/javascript;base64,'+Buffer.from(schema.outputFiles[0].text).toString('base64'));
const rows=project([model]);
assert.ok(validDisplayModels(rows,100,first.days[0].billing));
for(const bad of [{name:'https://private.test'},{title:'private'},{cnyPico:'bad'},{usdPico:'100'},{tokens:99},{unpricedTokens:1}]){
 assert.ok(!validDisplayModels([{...rows[0],...bad}],100,first.days[0].billing));
}
for(const name of ['vendor/多模态-3.7:preview','model:beta+tools','其他模型']){
 const projected=project([{...model,name}]);
 assert.equal(projected[0].name,name);
 assert.ok(validDisplayModels(projected,100,first.days[0].billing));
}
assert.equal(project(Array.from({length:25},(_,i)=>({...model,name:'any-model-'+i,tokens:4,usdPico:'4'}))).length,25);
// 100%-unpriced model must yield cnyPico: null even when FX rate is available.
const unpricedDay={day:'2026-12-12',tokens:100,billing:{usdPico:'0',pricedTokens:0,unpricedTokens:100,cnyPico:'0',cnyTokens:0},usage:{input:90,output:10},models:[{name:'unpriced-m',tokens:100,usdPico:'0',unpricedTokens:100}]};
const unpricedProj=dashboardCalendar(calendarSnapshot(JSON.stringify({days:[unpricedDay]})),{rate:'7.100000'});
assert.equal(unpricedProj.days[0].models[0].cnyPico,null);
assert.ok(validDisplayModels(unpricedProj.days[0].models,100,unpricedProj.days[0].billing));
console.log('PASS: custom names, RMB model amounts, unpriced null cnyPico, counts and cache field validation');
