import assert from 'node:assert/strict';
import {latestFx, memoryFxCache, isFxFresh} from '../lib/live-fx.ts';
const minute=60000,hour=60*minute;
const now=Math.floor(Date.now()/1000)*1000;
const iso=ms=>new Date(ms).toISOString();
const original=globalThis.fetch;
let disk=null,primary=0,backup=0,writes=0,clock=now,recovered=false,broken=false,hint='1800';
const cache={load:async()=>disk&&structuredClone(disk),save:async fx=>{writes++;disk=structuredClone(fx);}};
const attempt=offset=>{clock=now+offset;return latestFx(cache,clock);};
globalThis.fetch=async url=>{
 if(new URL(url).hostname==='api.exchangerate.dev'){
  primary++;
  if(!recovered)return new Response(null,{status:429,headers:hint?{'Retry-After':hint}:{}});
  return Response.json({result:'success',base:'USD',rates:{CNY:7.123},effective_at:{CNY:iso(clock)},source:'live'});
 }
 backup++;
 if(broken)return new Response(null,{status:503});
 return Response.json({result:'success',base_code:'USD',rates:{CNY:7.111},time_last_update_unix:Math.floor(clock/1000)});
};
try{
 const fallback=await attempt(0);
 assert.equal(fallback.rate,'7.111000');
 assert.equal(isFxFresh(fallback,now+5*minute),false,'Keep the normal five-minute quote freshness rule');
 assert.deepEqual(await attempt(6*minute),fallback,'No fabricated checkedAt during Retry-After');
 assert.deepEqual([primary,backup,writes],[1,1,1]);
 const reload=memoryFxCache(cache.load,cache.save);
 assert.deepEqual(await reload.load(),fallback,'No internal retry metadata in SSR data');
 assert.deepEqual(await reload.read(),fallback);
 recovered=true;
 const live=await attempt(30*minute);
 assert.equal(live.provider,'exchangerate.dev');
 assert.equal(live.rate,'7.123000');
 assert.deepEqual(disk,live,'Successful primary response removes the backoff');
 assert.deepEqual([primary,backup],[2,1]);
 recovered=false;disk=null;writes=primary=backup=0;hint='';
 for(let i=0;i<60;i++){
  const value=await attempt(i*minute);
  assert.equal(value.rate,'7.111000');
  assert.equal(value.stale,false);
 }
 assert.deepEqual([primary,backup,writes],[4,1,4],'Exponential backoff at 0, 5, 15 and 35 minutes');
 await attempt(hour);
 assert.deepEqual([primary,backup],[4,2],'Backup refresh is independent of the primary backoff');
 await attempt(75*minute);
 assert.equal(primary,5);
 const pause=new Date(now+2*hour).toUTCString();
 disk=null;writes=primary=backup=0;hint=pause;
 await attempt(0);
 broken=true;
 const stale=await attempt(hour);
 assert.equal(stale.stale,true);
 assert.equal(stale.rate,'7.111000');
 assert.deepEqual([primary,backup],[1,2]);
 await attempt(hour+minute-1);
 assert.deepEqual([primary,backup],[1,2]);
 broken=false;
 const restored=await attempt(hour+minute);
 assert.equal(restored.stale,false);
 assert.deepEqual([primary,backup],[1,3]);
 recovered=true;
 assert.equal((await attempt(2*hour)).provider,'exchangerate.dev');
 assert.equal(primary,2);
 assert.ok(!Object.keys(fallback).some(k=>/retry|backoff/i.test(k)));
 console.log('PASS: primary 429 backoff, Retry-After seconds/date, independent backup, stale retry, recovery and internal metadata isolation');
}finally{globalThis.fetch=original;}
