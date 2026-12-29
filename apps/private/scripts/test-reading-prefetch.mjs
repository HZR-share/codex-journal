import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['hooks/use-reading-day.ts'],bundle:true,write:false,platform:'browser',format:'esm'});
const {prefetchReadingDay}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const requests=[];
globalThis.fetch=url=>{
 const request=Promise.withResolvers();
 requests.push({url,send:value=>request.resolve(Response.json(value))});
 return request.promise;
};
const day='2026-12-12';
const read=(revision,selected=day)=>prefetchReadingDay(selected,'reading',v=>!!v?.day,undefined,revision);
const old=read(0),same=read(0);
assert.equal(requests.length,1);
const fresh=read(1);
assert.equal(requests.length,2,'a refresh must not adopt a previous revision');
requests[1].send({day,title:'fresh'});
assert.equal((await fresh).title,'fresh');
requests[0].send({day,title:'stale'});
await Promise.all([old,same]);
assert.equal((await read(1)).title,'fresh');
assert.equal(requests.length,2);
for(let i=1;i<=48;i++){
 if(i===48)await read(1);
 const other=new Date(Date.UTC(2026,0,i)).toISOString().slice(0,10);
 const next=read(1,other);
 requests.at(-1).send({day:other});
 await next;
}
const hot=read(1);
assert.equal(requests.length,50,'a recently used day should survive eviction');
assert.equal((await hot).title,'fresh');
console.log('PASS: same-revision deduplication, refresh race and reading-day LRU');

// Very slow reads must not fill every browser connection when a pointer
// travels over many dates. Existing requests remain joinable at capacity.
const pendingDays=Array.from({length:32},(_,i)=>new Date(Date.UTC(2026,6,i+1)).toISOString().slice(0,10));
const start=requests.length;
const waiting=pendingDays.map(day=>read(2,day));
waiting.push(read(2,pendingDays[0]));
const active=requests.slice(start);
for(const request of active)request.send({day:request.url.split('=')[1]});
const values=await Promise.all(waiting);
assert.equal(values.at(-1)?.day,pendingDays[0]);
assert.equal(active.length,4,'limit concurrent speculative reads');
const retry=read(2,pendingDays.at(-1));
requests.at(-1).send({day:pendingDays.at(-1)});
assert.equal((await retry)?.day,pendingDays.at(-1));
console.log('PASS: bounded speculative reads, in-flight reuse at capacity and a later retry');

const hangingDay='2026-10-20';
const realTimer=globalThis.setTimeout;
let expire;
try{
 globalThis.setTimeout=(callback,ms)=>{
  assert.equal(ms,15000);
  expire=callback;
  return 1;
 };
 globalThis.fetch=(url,{signal})=>new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 });
 const slow=read(3,hangingDay);
 expire();
 assert.equal(await slow,null);
}finally{globalThis.setTimeout=realTimer;}
globalThis.fetch=async()=>Response.json({day:hangingDay});
assert.equal((await read(3,hangingDay))?.day,hangingDay);
console.log('PASS: a timed-out request frees its slot and can be retried');
