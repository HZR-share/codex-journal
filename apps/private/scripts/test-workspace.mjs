import assert from 'node:assert/strict';
const base='http://127.0.0.1:'+Number(process.env.PRIVATE_PORT||5173),pub='http://127.0.0.1:'+Number(process.env.PUBLIC_PORT||5174);
async function req(path,b,origin=base,headers={}){
 const r=await fetch(origin+path,b?{signal:AbortSignal.timeout(12000),method:'POST',headers:{'Content-Type':'application/json',...headers},body:b===true?undefined:JSON.stringify(b)}:{});
 const text=await r.text();
 if(r.status===410){assert.equal(text,'');assert.match(r.headers.get('cache-control'),/no-store/);}
 else assert.match(r.headers.get('content-type'),/json/,path+' returned '+r.status);
 return {status:r.status,data:text?JSON.parse(text):null};
}
const get=async p=>(await req(p)).data,post=async(p,b)=>(await req(p,b)).data;
const before=(await get('/api/usage')).summary.total||0;
const stamp=Date.now();const source='repo:'+stamp.toString(16).padStart(24,'0');
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong'}).format(new Date());
const currentYear=today.slice(0,4),dataPath='/api/data?year='+currentYear;
const yearData=await get(dataPath);
const detailsCutoff=yearData.detailsFrom||'';
const used=new Set(yearData.notes.map(x=>x.day));
const recent=Array.from({length:14},(_,i)=>new Date(Date.parse(today+'T12:00:00Z')-i*86400000).toISOString().slice(0,10))
 .filter(d=>!detailsCutoff||d>=detailsCutoff);
const day=recent.find(d=>!used.has(d));
assert.ok(day&&recent.length>=3,'Fixtures need three dates inside the detail retention window');
// Midnight in the journal time zone is already in the past throughout the selected day.
const ev=(i,day,sourceKey=source)=>({id:`fixture-${stamp}-${i}`,thread:`fixture-${stamp}-${i}`,project:`raw-fixture-repo-${stamp}`,sourceKey,sourceName:'项目验证仓库',title:'项目中的界面与交互探索',summary:'',model:'test-model',occurred:day+'T00:00:00+08:00',input:100,output:20,cached:50,reasoning:10,total:120});
const [second,third]=recent.filter(d=>d!==day);
const events=[ev(0,day),ev(1,second),ev(2,third)];
const oldEvent=ev(3,'2024-01-01');
const device={id:'fixture-device-'+stamp,name:'Test device',coverage_start:[day,second,third].sort()[0],coverage_end:today};
const expectedAccepted=detailsCutoff?3:4;
for(let i=0;i<2;i++){
 const sync=await req('/api/sync',{events:[...events,oldEvent],device,final:true});
 assert.equal(sync.status,200,JSON.stringify(sync.data));
 assert.equal(sync.data.accepted,expectedAccepted,'Sync respects optional detail retention window');
}
const expectedTokens=expectedAccepted*120;
let usage=await get('/api/usage');assert.equal(usage.summary.total-before,expectedTokens);assert.ok(usage.trend.length>=2);
let ps=(await get('/api/projects')).projects,p=ps.find(x=>x.name==='项目验证仓库');assert.ok(p);const total=p.total;
await post('/api/projects',{action:'edit',id:p.id,name:'清楚的项目名',description:'稳定归类测试',pinned:true});await post('/api/sync',{events,device,final:false});ps=(await get('/api/projects')).projects;p=ps.find(x=>x.id===p.id);assert.equal(p.name,'清楚的项目名');assert.equal(p.total,total);
const detail=await get('/api/projects?id='+p.id);assert.ok(detail.threads.some(x=>x.thread===events[0].thread));
await post('/api/projects',{action:'split',id:p.id,name:'拆出的项目',threads:[events[0].thread]});ps=(await get('/api/projects')).projects;const split=ps.find(x=>x.name==='拆出的项目');assert.ok(split);await post('/api/sync',{events,device,final:false});assert.equal((await get('/api/projects?id='+split.id)).threads[0].thread,events[0].thread);
await post('/api/projects',{action:'merge',id:split.id,target:p.id});assert.equal((await get('/api/usage')).summary.total,before+expectedTokens);
const filtered=await get('/api/usage?from='+day+'&to='+day+'&model=test-model&project='+encodeURIComponent(p.id));assert.equal(filtered.summary.total,120);assert.equal((await req('/api/usage?from=2026-01-01&to=2024-01-01')).status,400);
let n=(await get(dataPath)).notes.find(x=>x.day===day);
await post('/api/notes',{action:'save',day,version:n?.version||0,title:'清楚的项目名',body:'围绕界面与交互继续探索。客户秘密资料 https://secret.example 私人邮箱 owner@example.test。'});
const subscription=await get('/api/publications');
assert.equal(typeof subscription.settings.enabled,'boolean');
assert.ok(!('notes' in subscription));
for (const action of ['edit','withdraw'])assert.equal((await req('/api/publications',{action,day,version:1})).status,400);
n=(await get(dataPath)).notes.find(x=>x.day===day);
assert.equal(n.title,'清楚的项目名');
const publication={tokens:filtered.summary.total};
const calendarVersion=Math.max(Date.now()+1000,stamp+1000);
const calendar={version:calendarVersion,days:[{day,tokens:publication.tokens}],coverage:[{start:day,end:day}]};assert.equal((await req('/api/calendar/publish',calendar,pub,{Authorization:'Bearer local-test-publish-key'})).status,200);const shown=(await req('/api/calendar',undefined,pub)).data;assert.deepEqual(Object.keys(shown).sort(),['coverage','coverageApproximate','days','liveFx']);assert.equal(shown.days[0].tokens,publication.tokens);assert.equal((await req('/api/calendar/publish',{...calendar,version:calendarVersion-1},pub,{Authorization:'Bearer local-test-publish-key'})).status,409);
const rich={...calendar,version:calendarVersion+1,days:[{day,tokens:publication.tokens,tasks:3,projects:1,hours:[publication.tokens,...Array(23).fill(0)]}],periods:[{key:'month:'+day.slice(0,7),tasks:3,projects:1}]};assert.equal((await req('/api/calendar/publish',rich,pub,{Authorization:'Bearer local-test-publish-key'})).status,200);const richShown=(await req('/api/calendar',undefined,pub)).data;assert.equal(richShown.periods[0].tasks,3);assert.equal(richShown.periods[0].projects,1);assert.equal((await req('/api/calendar/publish',{...rich,version:calendarVersion+2,days:[{...rich.days[0],projectName:'private'}]},pub,{Authorization:'Bearer local-test-publish-key'})).status,400);
// Check authorization before body parsing, then verify that no state changed.
assert.equal((await req('/api/calendar/publish',true,pub)).status,401);
assert.deepEqual((await req('/api/calendar',undefined,pub)).data.days,richShown.days);
assert.equal((await req('/api/notes?day='+day,undefined,pub)).status,410);
assert.equal((await req('/api/publish',true,pub)).status,410);
console.log('PASS: detail retention, date-filtered usage, stable projects, retired public notes, calendar projection, authorization, manual preservation and stale-version rejection.');
