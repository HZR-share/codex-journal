import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import {build} from 'esbuild';

const sql=new DatabaseSync(':memory:');
for(const file of fs.readdirSync('drizzle').filter(file=>file.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+file,'utf8'));
const setting=sql.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
setting.run('token_history_before','"2026-10-28"');
setting.run('billing_live_fx',JSON.stringify({checkedAt:new Date().toISOString(),rate:'7.100000',kind:'market_daily',stale:false}));
sql.exec(`INSERT INTO billing_revisions(revision,created_at) VALUES(0,'2026-10-29');
 INSERT INTO events(id,day,occurred,thread,title,project,model,input,cached,output,reasoning,total)
 VALUES('one','2026-11-01','2026-11-01T02:00:00Z','test-thread','test-title','test-project','test-model',10,0,0,0,10)`);
const update=n=>sql.prepare("UPDATE events SET input=?,total=? WHERE id='one'").run(n,n);
const stored=()=>sql.prepare('SELECT version,payload,status FROM calendar_publication WHERE id=1').get();
function query(q){
 const stmt=sql.prepare(q);
 let args=[];
 return {bind(...values){args=values;return this;},first(){return stmt.get(...args)??null;},all(){return {results:stmt.all(...args)};},run(){return {meta:{changes:stmt.run(...args).changes}};}};
}
globalThis.__calendarTest={DB:{prepare:query,async batch(statements){return statements.map(s=>s.all());}},PUBLIC_SITE_URL:'https://public.test',PUBLIC_WRITE_KEY:'test'};
const built=await build({entryPoints:['lib/public-calendar.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[
 {name:'fixture',setup(b){
  b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'test'}));
  b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env=globalThis.__calendarTest;'}));
 }}
]});
const {reconcilePublicCalendar:reconcile}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
const originalDigest=crypto.subtle.digest;
const oldFetch=globalThis.fetch;
const sent=[];
let pause;
crypto.subtle.digest=async function(...args){
 if(pause){const {reached,resume}=pause;pause=null;reached.resolve();await resume.promise;}
 return originalDigest.apply(this,args);
};
async function holdSnapshot(){
 const reached=Promise.withResolvers(),resume=Promise.withResolvers();
 pause={reached,resume};
 const done=reconcile();
 await Promise.race([reached.promise,done.then(()=>assert.fail('Calendar generation did not reach digest'))]);
 return async()=>{resume.resolve();return done;};
}
let response=async()=>Response.json({ok:true});
globalThis.fetch=async(url,options)=>{
 assert.equal(url,'https://public.test/api/calendar/publish');
 assert.doesNotMatch(options.body,/test-thread|test-title|test-project/);
 assert.ok(JSON.parse(options.body).days.some(d=>d.models?.some(m=>m.name==='test-model')));
 sent.push(JSON.parse(options.body));
 return response();
};
try{
 assert.deepEqual(sent,[]);
 const release=await holdSnapshot();
 update(20);
 assert.equal(await reconcile(),'published');
 await release();
 assert.deepEqual(sent.map(s=>s.days[0].tokens),[20],'An older snapshot must never claim a newer public version');
 assert.equal(JSON.parse(stored().payload).days[0].tokens,20);
 assert.equal(stored().version,1);
 assert.equal(await reconcile(true),'unchanged');

 update(30);
 const started=Promise.withResolvers(),delayed=Promise.withResolvers();
 response=async()=>{started.resolve();return delayed.promise;};
 const first=reconcile();
 await started.promise;
 response=async()=>Response.json({ok:true});
 assert.equal(await reconcile(),'published');
 delayed.resolve(new Response(null,{status:503}));
 await first;
 assert.equal(stored().status,'published','Late failure cannot revert a confirmed version');
 assert.equal(stored().version,2);
 const count=sent.length;
 await reconcile();
 assert.equal(sent.length,count,'A successful retry settles the same version');

 update(40);
 const finish=await holdSnapshot();
 setting.run('public_enabled','false');
 assert.equal(await finish(),'disabled');
 assert.equal(sent.length,count,'A pause during aggregation prevents publication');
 setting.run('public_enabled','true');
 assert.equal(await reconcile(),'published');
 assert.equal(stored().version,3);
 assert.equal(sent.at(-1).days[0].tokens,40);
 // Each visitor response converts the stored USD amount at the visitor
 // site's rate. A change in the private FX cache is not new activity.
 sql.exec(`INSERT INTO billing_prices(revision,model,effective,input,cached,output,source,verified)
  VALUES(0,'test-model','2026-10-29','1.123456','0.25','2','test','2026-10-29')`);
 await reconcile();
 const pricedVersion=stored().version;
 const dollars=sent.at(-1).days[0].billing.usdPico;
 assert.equal(dollars,'44938240');
 setting.run('billing_live_fx',JSON.stringify({checkedAt:new Date().toISOString(),rate:'6.750000',kind:'market_daily',stale:false}));
 await reconcile();
 const afterRateChange=stored().version;
 let quotes=0;
 sql.exec("DELETE FROM settings WHERE key='billing_live_fx'");
 const publish=globalThis.fetch;
 globalThis.fetch=async(url,options)=>{
  if(url.startsWith('https://public.test/'))return publish(url,options);
  quotes++;
  return Response.json({result:'success',base:'USD',source:'live',rates:{CNY:6.81},data_updated_at:new Date().toISOString()});
 };
 await reconcile();
 assert.deepEqual({reissued:stored().version-pricedVersion,afterRateChange:afterRateChange-pricedVersion,quotes},
  {reissued:0,afterRateChange:0,quotes:0});
 assert.equal(sent.at(-1).days[0].billing.usdPico,dollars);
 // Reproduce a previously acknowledged snapshot that lost its model rows in
 // migration 0004. The visitor endpoint rejects different content at the same
 // version, so restoring it must advance once even if no event has changed.
 const legacy=stored();
 const legacyHash=createHash('sha256').update(legacy.payload).digest('hex');
 sql.prepare('UPDATE calendar_publication SET hash=? WHERE id=1').run(legacyHash);
 sql.exec('CREATE TABLE public_calendar(id INTEGER PRIMARY KEY,version INTEGER NOT NULL,payload TEXT NOT NULL)');
 sql.prepare('INSERT INTO public_calendar VALUES(1,?,?)').run(legacy.version,legacy.payload);
 const visitor=()=>sql.prepare('SELECT version,payload FROM public_calendar WHERE id=1').get();
 const originalModels=JSON.parse(legacy.payload).days[0].models;
 assert.ok(originalModels.length>0);
 sql.exec(fs.readFileSync('../public/drizzle/0004_project_public_calendar.sql','utf8'));
 assert.equal(visitor().version,legacy.version);
 assert.equal(JSON.parse(visitor().payload).days[0].models,undefined);
 const beforeRestore=sent.length;
 setting.run('public_enabled','false');
 assert.equal(await reconcile(true),'disabled');
 assert.equal(stored().version,legacy.version);
 assert.equal(sent.length,beforeRestore);
 response=async()=>{
  const {version,...payload}=sent.at(-1);
  const write=sql.prepare('UPDATE public_calendar SET version=?,payload=? WHERE id=1 AND version<?')
   .run(version,JSON.stringify(payload),version);
  return write.changes?Response.json({ok:true}):new Response(null,{status:409});
 };
 setting.run('public_enabled','true');
 assert.equal(await reconcile(true),'published','Restoring a migrated snapshot requires a new version');
 assert.equal(visitor().version,legacy.version+1);
 assert.deepEqual(JSON.parse(visitor().payload).days[0].models,originalModels);
 assert.equal(await reconcile(true),'unchanged');
 assert.equal(sent.length,beforeRestore+1);
 console.log('PASS: legacy model projection repaired once after resume, without new events');
 console.log('PASS: private FX changes and empty FX storage do not require a new calendar delivery');
 console.log('PASS: concurrent calendar snapshots, late delivery failures, paused publishing and subsequent recovery');
}finally{crypto.subtle.digest=originalDigest;globalThis.fetch=oldFetch;sql.close();}
