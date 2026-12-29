import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import {build} from 'esbuild';

// Replay the actual read SQL. A turn completes independent requests together,
// and every write or attempt to contact a currency service fails the test.
const sql=new DatabaseSync(':memory:');
for(const f of fs.readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+f,'utf8'));
let pending=[],calls=0,turns=0,network=0;
function read(op){
 calls++;
 return new Promise((resolve,reject)=>{
  if(!pending.length)setImmediate(()=>{
   turns++;
   for(const job of pending.splice(0)){
    try{job.resolve(job.op());}catch(e){job.reject(e);}
   }
  });
  pending.push({op,resolve,reject});
 });
}
const db={
 prepare(query){
  assert.match(query,/^\s*(SELECT|WITH)\b/i);
  const stmt=sql.prepare(query);
  let args=[];
  const all=()=>({results:stmt.all(...args)});
  return {bind(...values){args=values;return this;},first:()=>read(()=>stmt.get(...args)??null),all:()=>read(all),exec:all};
 },
 batch:items=>read(()=>items.map(i=>i.exec()))
};
globalThis.__reportHydration={DB:db};
const built=await build({entryPoints:['lib/billing-report.ts'],bundle:true,platform:'node',format:'esm',write:false,
 plugins:[{name:'fixture',setup(b){
  b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const env=globalThis.__reportHydration'}));
 }}]});
const {billingReport,overviewReport}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
const settings=sql.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)');
const event=sql.prepare('INSERT INTO events(id,day,occurred,thread,title,project,model,input,cached,output,reasoning,total,source,cached_known) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const price=sql.prepare("INSERT INTO billing_prices(revision,model,effective,input,cached,output,source,verified) VALUES(1,?,?,?,?,?,'custom','2026-11-01')");
for(let i=0;i<460;i++){
 const day='2026-11-'+String(1+Math.floor(i/20)).padStart(2,'0');
 const input=100+i*53,output=32+i*11,cached=i%7===0?0:i+2;
 const model=['gpt-5.3-codex','a','b','c','d','unknown','a-high'][i%7];
 event.run('id-'+i,day,day+'T'+String(i%20).padStart(2,'0')+':00:00Z','thread-'+(i%79),'title-'+i,'group-'+(i%9),model,input,cached,output,0,input+output,model==='a-high'?'antigravity':'codex',Number(i%17!==0));
}
const oldFetch=globalThis.fetch;
globalThis.fetch=async()=>{network++;throw Error('No external reads during SSR');};
const options={preferCachedFx:true};
const compare=async query=>{
 const params=new URLSearchParams(query);
 calls=turns=0;
 const grouped=await billingReport(params,options);
 const timings={turns,calls};
 assert.deepEqual(timings,{turns:1,calls:2},'Read the report and coverage in parallel, even on a cold database');
 assert.doesNotMatch(JSON.stringify(grouped),/primaryRetryAt|primaryBackoffMs/);
 params.set('export','1');
 const individual=await billingReport(params,options);
 assert.ok(individual.snapshot);
 assert.deepEqual(grouped,{...individual,snapshot:undefined});
 return timings;
};
const now=new Date().toISOString();
const setFx=rate=>settings.run('billing_live_fx',JSON.stringify({rate,asOf:now,checkedAt:now,kind:'live',stale:false,primaryRetryAt:Date.now()+600000,primaryBackoffMs:60000}));
try{
 await compare('');
 setFx('7.188121');
 await compare('');
 sql.exec("INSERT INTO billing_revisions VALUES(1,'2026-11-01')");
 for(const model of ['a','a-high','b','c']){
  price.run(model,'2026-11-05','0.000001','0.009','11.123456');
  price.run(model,'2026-11-14','999999.999999',model==='b'?'':'0.1234','0.78');
  price.run(model,'9998-11-18','1.000001','3','0.7');
 }
 price.run('d','9998-01-01','1.009','','5');
 let last;
 for(const rate of ['7.125400','6.999999','1','0.000001','999.999999']){
  setFx(rate);
  for(const query of ['','offset=30','offset=300','model=a','from=2026-11-08&to=2026-11-15','source=antigravity','model=absent'])
   last=await compare(query);
 }
 console.log('billing',last);
 calls=turns=0;
 const overview=await overviewReport(new URLSearchParams(),options);
 assert.equal(overview.fxStale,false);
 assert.doesNotMatch(JSON.stringify(overview),/primaryRetryAt|primaryBackoffMs/);
 console.log('overview',{turns,calls});
 assert.equal(calls,1);
 assert.equal(network,0);
 for(const day of overview.payload.days){
  assert.equal(day.models.reduce((sum,m)=>sum+m.tokens,0),day.tokens);
  assert.equal(new Set(day.models.map(m=>m.name)).size,day.models.length);
  assert.ok(!day.models.some(m=>m.name==='a-high'));
  assert.ok(day.models.every((m,i)=>!i||day.models[i-1].tokens>=m.tokens));
  assert.ok(day.models.every(m=>m.unpricedTokens===m.tokens?m.cnyPico===null:/^\d+$/.test(m.cnyPico)));
 }
 const filtered=await overviewReport(new URLSearchParams('source=antigravity&model=a'),options);
 assert.ok(filtered.payload.days.length);
 for(const day of filtered.payload.days){
  assert.deepEqual(day.models.map(m=>m.name),['a']);
  assert.equal(day.models[0].tokens,day.tokens);
 }
 const normalBatch=db.batch;
 for(const [query,expected] of [['source=all',overview],['source=antigravity&model=a',filtered]]){
  let attempts=0;
  db.batch=items=>{
   if(++attempts===1)return Promise.reject(Error('transient read failure'));
   assert.equal(items.length,6);
   return normalBatch(items);
  };
  try{
   assert.deepEqual(await overviewReport(new URLSearchParams(query)),expected);
   assert.equal(attempts,2);
  }finally{db.batch=normalBatch;}
 }
 let failures=0;
 db.batch=async()=>{failures++;throw Error('persistent failure');};
 try{
  await assert.rejects(overviewReport(new URLSearchParams('source=all')),/persistent failure/);
  assert.equal(failures,2);
 }finally{db.batch=normalBatch;}
 assert.equal(network,0);
 const catalog=(await billingReport(new URLSearchParams('model=a'),options));
 assert.ok(catalog.availablePriceModels.includes('a-high'));
 assert.ok(!catalog.availableModels.includes('a-high'));
 console.log('PASS: grouped and row-wise pricing, every report dimension, missing and future rates, one SSR turn');
}finally{sql.close();globalThis.fetch=oldFetch;}
