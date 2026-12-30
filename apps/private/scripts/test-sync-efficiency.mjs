import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';

// A simulated D1 turn completes all concurrent calls before the next group.
// Count round trips and actual changed rows separately from statement count.
const sql=new DatabaseSync(':memory:');
for(const file of fs.readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+file,'utf8'));
let pending=[],calls=0,rounds=0,changes=0,statements=0;
function queue(op){
 calls++;
 return new Promise((resolve,reject)=>{
  if(!pending.length)setImmediate(()=>{
   rounds++;
   for(const item of pending.splice(0)){
    try{item.resolve(item.op());}catch(error){item.reject(error);}
   }
  });
  pending.push({op,resolve,reject});
 });
}
function prepare(query){
 const statement=sql.prepare(query);
 let args=[];
 const run=kind=>{
  statements++;
  if(kind==='first')return statement.get(...args)??null;
  if(kind==='all'||/^\s*(SELECT|WITH)\b/i.test(query))return {results:statement.all(...args)};
  const result=statement.run(...args);
  changes+=Number(result.changes);
  return {meta:{changes:Number(result.changes)}};
 };
 return {bind(...params){args=params;return this;},all:()=>queue(()=>run('all')),first:()=>queue(()=>run('first')),run:()=>queue(()=>run('run')),execute:()=>run('batch')};
}
const db={prepare,batch:ops=>queue(()=>{
 sql.exec('BEGIN');
 try{const result=ops.map(s=>s.execute());sql.exec('COMMIT');return result;}
 catch(error){sql.exec('ROLLBACK');throw error;}
})};
globalThis.__syncTest={DB:db,PUBLIC_SITE_URL:'https://public.test',PUBLIC_WRITE_KEY:'test'};
const built=await build({stdin:{contents:"export {repairUsage} from './lib/repair-usage';export {syncUsage} from './lib/sync-usage';export {dayKey} from './lib/journal';export {GET as notesGET,POST as notesPOST} from './app/api/notes/route';export {loadHomeMetadata} from './lib/projects';",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[
 {name:'fixture',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'test'}));
 b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env=globalThis.__syncTest;'}));}}
]});
const {repairUsage,syncUsage,dayKey,notesGET,notesPOST,loadHomeMetadata}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
const day='2026-11-15',device={id:'mock-device',name:'mock machine',coverage_start:day,coverage_end:day};
const events=Array.from({length:30},(_,i)=>({id:'event-'+i,thread:'thread-'+i,project:'repo-'+(i%3),sourceKey:'repo:'+String(i%3+1).repeat(24),sourceName:'测试仓库'+(i%3),title:'test title',summary:'',model:'fixture',occurred:day+'T03:00:00Z',input:10,cached:1,output:2,reasoning:1,total:12}));
const settings=sql.prepare('INSERT INTO settings VALUES(?,?)');
settings.run('token_history_before','"2026-10-28"');
settings.run('model_price_sync',JSON.stringify({day:dayKey(),models:['fixture'],antigravityModels:[]}));
settings.run('billing_live_fx',JSON.stringify({rate:'7.000000',checkedAt:new Date().toISOString(),stale:false,kind:'market_daily'}));
const upload=async (rows,final=false)=>{
 const response=await syncUsage(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({device,events:rows,final})}),'codex');
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 const receipt=await response.json();
 assert.equal(receipt.accepted,rows.length);
 return receipt;
};
const results={};
async function measure(name,action){
 calls=rounds=changes=statements=0;
 await action();
 results[name]={rounds,calls,statements,changes};
}
let sent=0,offline=false;
const deliveries=[];
const original=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
 assert.equal(url,'https://public.test/api/calendar/publish');
 assert.doesNotMatch(options.body,/mock|test title|thread-|repo-/);
 assert.ok(JSON.parse(options.body).days.some(d=>d.models?.some(m=>m.name==='fixture')));
 sent++;
 deliveries.push(JSON.parse(options.body));
 return offline?new Response(null,{status:503}):Response.json({ok:true});
};
try{
 await measure('new',()=>upload(events));
 await measure('same',()=>upload(events));
 await measure('one',()=>upload(events.slice(0,1)));
 assert.equal(sql.prepare('SELECT count(*) n FROM thread_projects').get().n,30);
 assert.equal(sql.prepare('SELECT count(*) n FROM projects').get().n,3);
 assert.equal(sql.prepare('SELECT count(*) n FROM devices').get().n,0);
 await upload([],true);
 await measure('finish',()=>upload([],true));
 assert.equal(sent,1,'Same aggregate does not require a second publication');
 assert.equal(sql.prepare('SELECT sum(total) n FROM events').get().n,360);
 assert.equal(sql.prepare('SELECT count(*) n FROM devices').get().n,1);
 assert.equal(sql.prepare('SELECT status FROM calendar_publication').get().status,'published');
 assert.ok(results.new.rounds<=10,'First registration should scale with distinct sources');
 assert.ok(results.same.rounds<=3);
 assert.equal(results.same.changes,0,'A replay cannot change event or source rows');
 assert.equal(results.one.changes,0);
 assert.ok(results.finish.rounds<=5&&results.finish.calls<=7,'The final batch should reuse its retention check');
 const changed={...events[0],title:'corrected',input:11,total:13};
 await upload([changed]);
 assert.equal(sql.prepare('SELECT total FROM events WHERE id=?').get(changed.id).total,13);
 assert.equal(sql.prepare('SELECT title FROM events WHERE id=?').get(changed.id).title,'corrected');
 offline=true;
 const queued=await upload([],true);
 assert.deepEqual(queued,{ok:true,complete:true,accepted:0,filtered:0,publication:'retry'});
 assert.equal(deliveries.at(-1).days[0].tokens,361,'An empty final must include earlier corrections');
 const queuedVersion=deliveries.at(-1).version;
 offline=false;
 assert.equal((await upload([],true)).publication,'published');
 assert.equal(deliveries.at(-1).version,queuedVersion,'An empty final retries without duplicating usage');
 assert.equal(sql.prepare('SELECT sum(total) n FROM events').get().n,361);
 assert.equal(sent,3);
 const bulk=Array.from({length:301},(_,i)=>({...events[0],id:'bulk-'+i,thread:'bulk-thread',day}));
 // Default mode (no DETAILS_FROM): pre-2026-10-28 events and notes are accepted and preserved.
 const histEvents=[
  {...bulk[0],id:'hist-2025',thread:'hist-t1',title:'historical task',occurred:'2025-06-15T04:00:00Z'},
  {...bulk[0],id:'hist-2026',thread:'hist-t2',title:'historical task',occurred:'2026-10-27T04:00:00Z'},
 ];
 const histRes=await syncUsage(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({device:{...device,coverage_start:'2025-06-15'},events:histEvents,final:false})}),'codex');
 assert.deepEqual(await histRes.json(),{ok:true,accepted:2,filtered:0,complete:false,publication:'pending'});
 assert.equal((await loadHomeMetadata()).detailsFrom,null);
 const noteSave=await notesPOST(new Request('https://private.test/api/notes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'save',day:'2025-06-15',version:0,title:'历史手记',body:'完整保留早期记录。'})}));
 assert.equal(noteSave.status,200);
 const noteRead=await notesGET(new Request('https://private.test/api/notes?day=2025-06-15'));
 assert.equal((await noteRead.json()).note?.title,'历史手记');
 const old={...bulk[0],id:'archived',occurred:'2026-10-26T02:00:00Z'};
 // Preserve unmatched hours and roll back partial details, including a one-counter mismatch.
 sql.exec("INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES('retained:hour','2026-10-25','2026-10-25T03:00:00Z','','','','','',10,1,2,1,12)");
 const historic={...old,id:'restore',title:'legacy',thread:'thread-0',occurred:'2026-10-25T03:00:00Z'};
 const attempt=await syncUsage(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({device,events:[{...historic,cached:0}]})}),'codex');
 assert.ok(attempt.status>=400);
 assert.deepEqual(sql.prepare("SELECT id FROM events WHERE day='2026-10-25'").all().map(r=>r.id),['retained:hour']);
 await upload([historic]);await upload([historic]);
 assert.deepEqual(sql.prepare("SELECT id FROM events WHERE day='2026-10-25'").all().map(r=>r.id),['restore']);
 // A byte/count split must not orphan projects or count anonymous tokens twice.
 const fragments=Array.from({length:301},(_,i)=>({...old,id:'part-'+i,thread:'historical-thread',title:'historic',occurred:'2025-07-01T03:00:00Z'}));
 sql.exec("INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES('retained:big','2025-07-01','2025-07-01T03:00:00Z','','','','','',3010,301,602,301,3612)");
 for(let i=0;i<2;i++){
  assert.equal((await upload(fragments.slice(0,300))).staged,300);
  assert.equal(sql.prepare("SELECT count(*) n FROM thread_projects WHERE thread='historical-thread'").get().n,0);
  assert.equal(sql.prepare("SELECT sum(total) n FROM events WHERE day='2025-07-01'").get().n,3612);
 }
 await upload(fragments.slice(300));
 assert.equal(sql.prepare("SELECT count(*) n FROM events WHERE day='2025-07-01'").get().n,301);
 assert.equal(sql.prepare("SELECT count(*) n FROM settings WHERE key LIKE 'history_stage:%'").get().n,0);
 const total=()=>sql.prepare("SELECT count(*) n,sum(total) tokens FROM events WHERE thread='bulk-thread'").get();
 for(const restart of [false,true]){
  await upload(bulk.slice(0,300));
  if(!restart)assert.equal(total().n,300);
  await upload(bulk.slice(300));
  await upload([],true);
  assert.deepEqual({...total()},{n:301,tokens:3612});
 }
 assert.equal(sql.prepare("SELECT count(DISTINCT thread) AS n FROM events WHERE title='test title'").get().n,30);
 // Replaying fallback placeholders must produce 0 event row writes and preserve rich metadata.
 const rich={...events[0],id:'placeholder-check',thread:'thread-0',title:'Rich Title',summary:'Rich Summary',project:'repo-0',model:'fixture'};
 await upload([rich]);
 await measure('placeholderReplay',()=>upload([{...rich,title:'未命名任务',summary:'',project:'未分类项目',model:'未知模型'}]));
 const preserved=sql.prepare("SELECT title,summary,project,model FROM events WHERE id='placeholder-check'").get();
 assert.deepEqual({...preserved},{title:'Rich Title',summary:'Rich Summary',project:'repo-0',model:'fixture'});
 // Reject pre-2000 timestamps and blank device IDs with 400.
 for(const badBody of [
  {device:{...device,id:'   '},events:[],final:false},
  {device,events:[{...rich,id:'ancient',occurred:'1999-12-31T23:59:59Z'}],final:false},
  {device,events:[{...rich,id:'neg-year',occurred:'-000001-01-01T00:00:00Z'}],final:false},
 ]){
  const badRes=await syncUsage(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(badBody)}),'codex');
  assert.equal(badRes.status,400);
 }
const keep='u-'+'1'.repeat(64),drop='u-'+'2'.repeat(64);
const twin=[keep,drop].map(id=>({...events[0],id}));
await upload(twin);
const at=new Date(twin[0].occurred).toISOString();
const pair={keep,drop,at,otherAt:at,input:10,cached:1,output:2,reasoning:1,total:12};
const readTwin=()=>sql.prepare("SELECT * FROM events WHERE id IN (?,?) ORDER BY id").all(keep,drop);
const originalTwin=readTwin();
assert.equal((await (await repairUsage('preview',[pair])).json()).eligible.length,1);
assert.equal((await repairUsage('archive',[pair,pair])).status,400);
await assert.rejects(repairUsage('archive',[{...pair,cached:0}]));
assert.deepEqual(readTwin(),originalTwin);
for(let i=0;i<2;i++){
 assert.equal((await (await repairUsage('archive',[pair])).json()).archived.length,1);
 await upload(twin);
 assert.deepEqual(readTwin(),originalTwin.slice(0,1));
}
await repairUsage('restore',[pair]);
assert.deepEqual(readTwin(),originalTwin);
 // A checkpoint belongs to this database and one collector only. Backups
 // taken mid-upload, concurrent runs and resets cannot acknowledge a delta.
 const scope='b'.repeat(64),loopback='http://127.0.0.1:5175/api/sync';
 const localPost=(payload,url=loopback)=>syncUsage(new Request(url,{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
 }),'codex');
 const begin=async(previous=null,idle=false)=>{
  const res=await localPost({action:'beginLocalSync',scope,previous,idle});
  assert.equal(res.status,200);
  const info=await res.json();
  assert.equal(info.localSyncVersion,1);
  return info;
 };
 const localUpload=(session,rows=[],final=false,batch=0)=>localPost({events:rows,device,final,localSync:{scope,session,batch}});
 const probe={action:'beginLocalSync',scope,previous:null,idle:false};
 assert.equal((await localPost(probe,'https://private.test/api/sync')).status,400);
 assert.equal((await localPost({...probe,scope:'bad'})).status,400);
 const partial=await begin();
 const partialBody={device:{...device,id:'partial'},events:[],localCheckpoint:true,final:false,localSync:{scope,session:partial.session,batch:0}};
 assert.equal((await localPost({...partialBody,final:true})).status,400);
 const partialAck=await (await localPost(partialBody)).json();
 assert.equal(partialAck.complete,false);
 assert.equal(partialAck.localCheckpoint,true);
 assert.equal(sql.prepare("SELECT count(*) n FROM devices WHERE id='partial'").get().n,0);
 assert.equal((await begin(partial.session,true)).resume,true);
 const first=await begin();
 assert.equal(first.resume,false);
 const added={...events[0],id:'local-new'};
 assert.equal((await (await localUpload(first.session,[added])).json()).session,first.session);
 // Snapshot after batch 0, then restore it after batch 1 was acknowledged.
 const saved=sql.prepare("SELECT key,value FROM settings WHERE key GLOB 'local_sync_v1:*'").get();
 const more={...added,id:'more'};
 for(let i=0;i<2;i++){
  const confirmed=await localUpload(first.session,[more],false,1);
  assert.equal(confirmed.status,200);
  assert.equal((await confirmed.json()).batch,1);
 }
 sql.prepare('DELETE FROM events WHERE id=?').run(more.id);
 sql.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(saved.key,saved.value);
 assert.equal((await localUpload(first.session,[],true,2)).status,409);
 assert.equal((await localUpload(first.session,[more],false,2)).status,409);
 const interrupted=await begin(first.session,true);
 assert.equal(interrupted.resume,false);
 const rejected={...added,id:'stale'};
 assert.equal((await localUpload(first.session,[rejected])).status,409);
 assert.equal(sql.prepare("SELECT count(*) n FROM events WHERE id='stale'").get().n,0);
 assert.equal((await localUpload(interrupted.session,[added])).status,200);
 for(let i=0;i<2;i++){
  const ack=await localUpload(interrupted.session,[],true,1);
  assert.equal(ack.status,200);
  assert.equal((await ack.json()).session,interrupted.session);
 }
 assert.equal((await localUpload(interrupted.session,[rejected])).status,409);
 const idle=await begin(interrupted.session,true);
 assert.equal(idle.resume,true);
 assert.equal(idle.session,interrupted.session);
 const delta=await begin(idle.session);
 assert.equal(delta.resume,true);
 assert.notEqual(delta.session,idle.session);
 assert.equal((await localUpload(idle.session,[],true)).status,409);
 assert.equal((await localUpload(delta.session,[],true)).status,200);
 // Replaying identical rows does not invalidate another collector. A
 // conflicting overwrite invalidates both active and completed receipts.
 await upload([added]);
 assert.equal((await begin(delta.session,true)).resume,true);
 const other='a'.repeat(64);
 const second=await (await localPost({...probe,scope:other})).json();
 const otherUpload=(rows,batch,final=false)=>localPost({device,events:rows,final,localSync:{scope:other,session:second.session,batch}});
 assert.equal((await otherUpload([{...added,input:128,total:130}],0)).status,200);
 assert.equal((await localUpload(delta.session,[],true)).status,409);
 assert.equal((await otherUpload([],1,true)).status,200);
 assert.equal((await begin(delta.session,true)).resume,false);
 const active=await begin();
 assert.equal((await localUpload(active.session,[added])).status,200);
 await upload([{...added,input:128,total:130}]);
 assert.equal((await localUpload(active.session,[],true,1)).status,409);
 // The Antigravity final writes a device even with no usage rows. Losing
 // that transaction must prevent the following Codex seal from succeeding.
 const paired=await begin();
 const agDevice={...device,id:'antigravity:'+'7'.repeat(64)};
 const finishOther=()=>syncUsage(new Request(loopback+'/antigravity',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({events:[],device:agDevice,final:true,deferPublication:true,
    localSync:{scope,session:paired.session,batch:0}})
 }),'antigravity');
 const marker=sql.prepare('SELECT value FROM settings WHERE key=?').get(saved.key);
 for(let i=0;i<2;i++)assert.equal((await finishOther()).status,200);
 assert.ok(sql.prepare('SELECT id FROM devices WHERE id=?').get(agDevice.id));
 sql.prepare('DELETE FROM devices WHERE id=?').run(agDevice.id);
 sql.prepare('UPDATE settings SET value=? WHERE key=?').run(marker.value,saved.key);
 assert.equal((await localUpload(paired.session,[],true,1)).status,409);
 assert.equal((await finishOther()).status,200);
 assert.equal((await localUpload(paired.session,[],true,1)).status,200);
 assert.ok(sql.prepare('SELECT id FROM devices WHERE id=?').get(agDevice.id));
 const replacement=await begin();
 assert.equal((await localUpload(replacement.session,[],true)).status,200);
 sql.exec('DELETE FROM events');
 assert.equal((await begin(replacement.session,true)).resume,false);
 console.log(JSON.stringify(results));
}finally{globalThis.fetch=original;sql.close();}
