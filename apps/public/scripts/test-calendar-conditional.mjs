import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';

const db=new DatabaseSync(':memory:');
db.exec("CREATE TABLE public_calendar(id INTEGER PRIMARY KEY,version INTEGER,payload TEXT)");
let reads=0,bytes=0;
globalThis.__conditional={
 db:{prepare(q){
  const sql=db.prepare(q);
  let args=[];
  return {bind(...a){args=a;return this;},async first(){
   reads++;
   const row=sql.get(...args);
   bytes+=Buffer.byteLength(row?.payload??'');
   return row;
  }};
 }},
 rate:'7.000000'
};
const compiled=await build({entryPoints:['app/api/calendar/route.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'mock',setup(b){
 b.onResolve({filter:/^cloudflare:workers$|\/calendar-fx$/},a=>({path:a.path,namespace:'qa'}));
 b.onLoad({filter:/.*/,namespace:'qa'},a=>({contents:a.path.includes('workers')
  ?'export const env={DB:globalThis.__conditional.db};'
  :'export const readCalendarFx=async()=>({rate:globalThis.__conditional.rate,checkedAt:"2026-12-12",stale:false});'}));
}}]});
const {GET}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const get=(view,etag)=>GET(new Request('https://fixture.invalid/api/calendar?view='+view,{headers:etag?{'If-None-Match':etag}:{}}));
const update=(version,n=365)=>{
 const days=Array.from({length:n},(_,i)=>({
  day:new Date(Date.UTC(2025,0,1+i)).toISOString().slice(0,10),tokens:100,private:'hidden',
  billing:{usdPico:'1000000000000',cnyPico:'0',pricedTokens:100,unpricedTokens:0,cnyTokens:0},
  usage:{input:90,output:10,cached:30,reasoning:null},
  models:[{name:'gpt-6-astra',tokens:100,usdPico:'1000000000000',unpricedTokens:0}]
 }));
 db.prepare("INSERT OR REPLACE INTO public_calendar VALUES(1,?,?)").run(version,JSON.stringify({days,coverage:[]}));
};
update(1);
const first=await get('dashboard');
const tag=first.headers.get('etag');
assert.doesNotMatch(await first.text(),/hidden|private/);
const payloadBytes=bytes;
assert.ok(payloadBytes>100000);
bytes=reads=0;
const ms=[];
for(let i=0;i<30;i++){
 const start=performance.now();
 const r=await get('dashboard',tag);
 assert.equal(r.status,304);
 assert.equal(await r.text(),'');
 ms.push(performance.now()-start);
}
const seen=bytes;
assert.equal(reads,30);
for(const view of ['home','full','usage']){
 const r=await get(view,tag);
 assert.equal(r.status,200);
 const json=await r.json();
 assert.equal(json.days.length,365);
 for(const day of json.days){
  if(view==='full'||view==='dashboard')assert.deepEqual(Object.keys(day.models[0]).sort(),['cnyPico','name','tokens','unpricedTokens']);
  else assert.equal(day.models,undefined);
 }
 assert.doesNotMatch(JSON.stringify(json),/hidden|private/);
}
assert.match(tag,/cal:v3:dashboard/);
assert.equal((await get('dashboard',tag.replace('cal:v3','cal:v2'))).status,200);
globalThis.__conditional.rate='6.000000';
const changed=await get('dashboard',tag);
assert.equal(changed.status,200);
assert.equal((await changed.json()).days[0].models[0].cnyPico,'6000000000000');
const revised=changed.headers.get('etag');
update(2,1);
const small=await get('dashboard',revised);
assert.equal(small.status,200);assert.equal((await small.json()).days.length,1);
assert.equal((await get('dashboard',small.headers.get('etag'))).status,304);
db.exec('DELETE FROM public_calendar');
const empty=await get('dashboard',small.headers.get('etag'));
assert.equal(empty.status,200);assert.deepEqual((await empty.json()).days,[]);
update(2,2);
assert.equal((await (await get('dashboard',empty.headers.get('etag'))).json()).days.length,2);
// Unexpected D1 errors must return 500 with Cache-Control: no-store.
const realPrepare=globalThis.__conditional.db.prepare;
globalThis.__conditional.db.prepare=()=>({bind(){return this;},async first(){throw Error('D1 unavailable');}});
const failed=await get('dashboard');
assert.equal(failed.status,500);
assert.equal(failed.headers.get('cache-control'),'no-store');
globalThis.__conditional.db.prepare=realPrepare;
ms.sort((a,b)=>a-b);
console.log(JSON.stringify({payloadBytes,readsPerRequest:1,repeatPayloadBytes:seen/30,median:ms[14],p90:ms[26]}));
if(!process.env.BASELINE)assert.equal(seen,0);
db.close();

