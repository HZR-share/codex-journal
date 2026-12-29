import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import {priceEvent,emptyTotal,addTotal,decimalMicro,money} from '../lib/billing-core.ts';
const realFetch=globalThis.fetch;
const fxResponse=()=>Response.json({result:'success',base:'USD',source:'ecb_daily',market_session:'weekend',rates:{CNY:7.2},data_updated_at:new Date().toISOString()});
globalThis.fetch=async()=>fxResponse();
const event={day:'2026-10-31',model:'priced-model',input:1000000,cached:600000,output:100000,total:1100000};
const config={revision:0,prices:[{model:event.model,effective:event.day,input:'2',cached:'0.1',output:'10',source:'自定义',verified:event.day}],fx:[{effective:event.day,rate:'7.2'}]};
assert.deepEqual(priceEvent(event,config),{usdPico:'1860000000000',cnyPico:'13392000000000',pricedTokens:1100000,unpricedTokens:0,cnyTokens:1100000});
assert.equal(priceEvent({...event,reasoning:80000},config).usdPico,'1860000000000','Reasoning is already part of output');
assert.equal(priceEvent({...event,day:'2026-10-30'},config).usdPico,'1860000000000','Earlier identifiable events use current price');
assert.equal(priceEvent({...event,day:'2026-10-30'},{...config,priceAsOfDay:'2026-10-30'}).unpricedTokens,event.total,'Do not apply future scheduled prices');
assert.equal(priceEvent({...event,model:''},config).unpricedTokens,event.total);
assert.equal(priceEvent(event,{...config,fx:[]}).cnyTokens,0);
assert.equal(priceEvent(event,{...config,prices:[...config.prices,{...config.prices[0],effective:'2026-11-01',input:'4'}]}).usdPico,'1860000000000');
assert.equal(money('1'),'<0.01');assert.equal(money('10000000000'),'0.01');assert.equal(money('1015000000000'),'1.02');assert.equal(money('0'),'0.00');
for(const value of ['-1','NaN','Infinity','0.1234567','1e2'])assert.throws(()=>decimalMicro(value));
const sql=new DatabaseSync(':memory:'),publicSQL=new DatabaseSync(':memory:');
for(const [root,db] of [['.',sql],['../public',publicSQL]])for(const file of fs.readdirSync(root+'/drizzle').filter(f=>f.endsWith('.sql')).sort())db.exec(fs.readFileSync(root+'/drizzle/'+file,'utf8'));
function binding(db){return {prepare(query){let args=[];return {read:/^\s*(SELECT|WITH)\b/i.test(query),bind(...values){args=values;return this;},async first(){return db.prepare(query).get(...args)||null;},async all(){return {results:db.prepare(query).all(...args)};},async run(){return {meta:{changes:Number(db.prepare(query).run(...args).changes)}};}};},async batch(statements){db.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await (s.read?s.all():s.run()));db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}};}
globalThis.__billingTestPrivate={DB:binding(sql),PUBLIC_WRITE_KEY:'local-test',PUBLIC_SITE_URL:'https://public.test'};
globalThis.__billingTestPublic={DB:binding(publicSQL),PUBLIC_WRITE_KEY:'local-test'};
async function bundle(contents,env){const result=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'test-environment',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env=globalThis.'+env}));}}]});return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));}
const api=await bundle("export * from './lib/billing'; export * from './lib/billing-report'; export {syncModelPrices} from './lib/model-price-sync'; export {catalogPrices} from './lib/model-prices'; export {POST as settingsPOST} from './app/api/billing/config/route';export {GET as reportGET} from './app/api/billing/route';export {GET as overviewGET} from './app/api/overview/route';export {GET as dataGET} from './app/api/data/route';export {reconcilePublicCalendar} from './lib/public-calendar';export {POST as syncPOST} from './app/api/sync/route';export {POST as antigravityPOST} from './app/api/sync/antigravity/route';export {GET as usageGET} from './app/api/usage/route';",'__billingTestPrivate');
const publicAPI=await bundle("export {POST} from '../public/app/api/calendar/publish/route';export {GET} from '../public/app/api/calendar/route';",'__billingTestPublic');
// Identical raw IDs can mean a preset on one source and a literal on another.
{
 const named='gpt-6-astra', variant=named+'-high', unknown='vendor/智能模型 · '+named;
 const date='2026-11-06';
 const insert=sql.prepare('INSERT INTO events(id,day,occurred,thread,title,project,source,model,input,cached,output,reasoning,total) VALUES(?,?,?,?,?,?,?,?,?,0,0,0,?)');
 const rows=[['codex',variant,10],['antigravity',variant,20],['codex',named,30],['codex',unknown,40]];
 for(const [i,[source,model,n]] of rows.entries())insert.run('fixture-'+i,date,date+'T01:00:00Z','private-id-'+i,'private-title','private-project',source,model,n,n);
 const cfg={revision:1,fx:[],liveFx:{rate:'7.000000'},prices:[variant,named].map((model,i)=>({model,effective:date,input:String(i+1),cached:'0',output:'0'}))};
 const grouped=await api.publicUsageStatement().all();
 const entry=api.publicUsageDays(cfg,grouped.results).get(date);
 const expected=[['gpt-6-astra',50,'80000000',0],[variant,10,'10000000',0],[unknown,40,'0',40]];
 for(const [name,tokens,usdPico,unpricedTokens] of expected)assert.deepEqual(entry.models.find(m=>m.name===name),{name,tokens,usdPico,unpricedTokens});
 assert.equal(entry.billing.usdPico,'90000000');
 assert.equal(entry.billing.cnyPico,'630000000');
 assert.equal(entry.billing.unpricedTokens,40);
 assert.doesNotMatch(JSON.stringify(entry),/private|antigravity|codex/);
 sql.exec("DELETE FROM events WHERE id LIKE 'fixture-%'");
}
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Hong_Kong'}).format(new Date());
const cold=await api.overviewGET(new Request('https://private.test/api/overview?source=all'));
assert.equal(cold.status,200);
assert.equal(sql.prepare('SELECT count(*) n FROM billing_revisions').get().n,0,'Cold GET does not seed pricing');
assert.equal(sql.prepare("SELECT count(*) n FROM settings WHERE key<>'billing_live_fx'").get().n,0,'Cold GET does not persist history or other settings');
assert.equal(JSON.parse(sql.prepare("SELECT value FROM settings WHERE key='billing_live_fx'").get().value).rate,'7.200000','A successful cold FX fetch warms the durable cache');
const initial=await api.billingConfig();assert.equal(initial.revision,0);assert.ok(initial.prices.every(p=>p.effective===today));assert.deepEqual((await api.billingConfig()),initial);
sql.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('token_history_before',JSON.stringify('2026-10-28'));
const insert=sql.prepare('INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
function add(id,model=event.model,day=event.day){insert.run(id,day,day+'T03:00:00Z',id,'private task','private raw summary','private project',model,event.input,event.cached,event.output,80000,event.total);}
add('one');add('two','unknown-model');add('retained','','2026-10-27');
sql.prepare("UPDATE events SET thread='',title='',summary='',project='' WHERE id='retained'").run();
const post=async payload=>{const r=await api.settingsPOST(new Request('https://private.test/api/billing/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}));return {status:r.status,data:await r.json()};};
await api.billingRows(new URLSearchParams());
const candidate={...config,prices:[...initial.prices,...config.prices]};
let preview=await post({action:'preview',config:candidate});assert.equal(preview.status,200,JSON.stringify(preview.data));assert.equal(preview.data.after.usdPico,'1860000000000');assert.equal((await api.billingConfig()).revision,0,'Preview must not save');
let retryFetch=false;const originalFetch=realFetch;globalThis.fetch=async(url,init)=>{if(String(url).startsWith('https://api.exchangerate.dev/'))return fxResponse();assert.equal(url,'https://public.test/api/calendar/publish');if(retryFetch)return new Response('retry',{status:503});return publicAPI.POST(new Request(url,init));};
const saved=await post({action:'save',config:candidate,fingerprint:preview.data.fingerprint});assert.equal(saved.status,200,JSON.stringify(saved.data));assert.equal(saved.data.publication,'published');
assert.equal((await post({action:'save',config:candidate,fingerprint:preview.data.fingerprint})).status,409);
const report=await api.billingReport(new URLSearchParams());assert.equal(report.summary.usdPico,'1860000000000');assert.equal(report.summary.unpricedTokens,event.total*2);assert.equal(report.tasks.length,3);assert.deepEqual(report.unpricedReasons,{removedModel:event.total,beforePriceEffective:0,missingPrice:event.total,missingUsage:0});assert.equal(report.liveFx.rate,'7.200000');
const filtered=await api.billingReport(new URLSearchParams({model:event.model}));assert.equal(filtered.summary.pricedTokens,event.total);
assert.equal(addTotal(emptyTotal(),filtered.summary).usdPico,filtered.summary.usdPico);
let published=await (await publicAPI.GET()).json();assert.deepEqual(published.days.reduce((s,d)=>addTotal(s,d.billing),emptyTotal()),report.summary);
const json=JSON.stringify(published);const storedCalendar=publicSQL.prepare('SELECT payload FROM public_calendar WHERE id=1').get().payload;for(const secret of ['private task','private project','private raw summary','thread'])for(const [surface,value] of [['API',json],['database',storedCalendar]])assert.ok(!value.includes(secret),surface+' leaked '+secret);assert.equal(published.coverageApproximate,true,'The public API identifies approximate coverage');
const requestPublic=payload=>publicAPI.POST(new Request('https://public.test/api/calendar/publish',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer local-test'},body:JSON.stringify(payload)}));
const base={version:1000,days:published.days,coverage:published.coverage,periods:published.periods,totals:published.totals};
for(const extra of [{...base,model:'secret'},{...base,totals:{...base.totals,project:'private project'}},{...base,totals:{...base.totals,tasks:-1}},{...base,totals:{...base.totals,tasksIncomplete:'false'}},{...base,periods:[{key:'recent:2026-99-99',tasks:1,projects:1}]},{...base,periods:[{key:'recent:2026-10-31',tasks:1,projects:1,thread:'private'}]},{...base,days:base.days.map((d,i)=>i?d:{...d,billing:{...d.billing,model:'secret'}})},{...base,days:base.days.map((d,i)=>i?d:{...d,billing:{...d.billing,usdPico:'NaN'}})},{...base,days:base.days.map((d,i)=>i?d:{...d,billing:{...d.billing,pricedTokens:999999999}})}])assert.equal((await requestPublic(extra)).status,400);
assert.equal((await publicAPI.POST(new Request('https://public.test/api/calendar/publish',{method:'POST',body:'{}'}))).status,401);
// A changed dataset invalidates a reviewed change.
let next={...saved.data.config,fx:[{effective:event.day,rate:'7.3'}]};preview=await post({action:'preview',config:next});add('three');assert.equal((await post({action:'save',config:next,fingerprint:preview.data.fingerprint})).status,409);
// Failed publication persists for retry; identical retries keep the public version.
preview=await post({action:'preview',config:next});retryFetch=true;assert.equal((await post({action:'save',config:next,fingerprint:preview.data.fingerprint})).data.publication,'retry');
const failed=sql.prepare('SELECT * FROM calendar_publication').get();assert.equal(failed.status,'retry');retryFetch=false;await api.reconcilePublicCalendar();assert.equal(sql.prepare('SELECT * FROM calendar_publication').get().version,failed.version);assert.equal(sql.prepare('SELECT * FROM calendar_publication').get().status,'published');
// Two concurrent writes based on one revision must leave one atomic winner.
const current=await api.billingConfig();const results=await Promise.allSettled([api.saveBillingConfig({...current,fx:[{effective:event.day,rate:'7.4'}]}),api.saveBillingConfig({...current,fx:[{effective:event.day,rate:'7.5'}]})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal((await api.billingConfig()).fx.length,1);
// Existing sync idempotency also preserves computed costs.
const syncEvent={id:'synced',day:event.day,occurred:event.day+'T03:00:00Z',thread:'sync-thread',title:'test title',summary:'',project:'test project',model:event.model,input:10,cached:6,output:1,reasoning:1,total:11};
const sync=()=>api.syncPOST(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({events:[syncEvent],device:{id:'local',coverage_start:event.day,coverage_end:event.day},final:false})}));assert.equal((await sync()).status,200);const before=(await api.billingReport(new URLSearchParams())).summary;assert.equal((await sync()).status,200);assert.deepEqual((await api.billingReport(new URLSearchParams())).summary,before);
const baseline=await api.billingReport(new URLSearchParams());add('historical-priced',event.model,'2026-10-30');const backfilled=await api.billingReport(new URLSearchParams());assert.equal(backfilled.currentPriceTokens,event.total);assert.equal(BigInt(backfilled.summary.usdPico)-BigInt(baseline.summary.usdPico),BigInt('1860000000000'));await api.reconcilePublicCalendar();const publicBackfilled=await (await publicAPI.GET()).json();assert.deepEqual(publicBackfilled.days.reduce((s,d)=>addTotal(s,d.billing),emptyTotal()),backfilled.summary);
assert.equal((await api.reportGET(new Request('https://private.test/api/billing?source=invalid'))).status,400);
const publicNow=await (await publicAPI.GET()).json();assert.deepEqual(publicNow.days.reduce((s,d)=>addTotal(s,d.billing),emptyTotal()),(await api.billingReport(new URLSearchParams())).summary);
const overview=await (await api.overviewGET(new Request('https://private.test/api/overview?source=all'))).json();assert.equal(overview.tasks,publicNow.totals.tasks,'Count unique known tasks across all days');assert.equal(overview.projects,publicNow.totals.projects,'Count unique known projects across all days');assert.equal(overview.tasksIncomplete,true,'Anonymous historical tasks are marked incomplete');assert.equal(overview.projectsIncomplete,true,'Anonymous historical projects are marked incomplete');assert.equal(publicNow.totals.tasksIncomplete,true);assert.equal(publicNow.totals.projectsIncomplete,true);assert.deepEqual(overview.fee,(await api.billingReport(new URLSearchParams())).summary);
const feeOnly=await (await api.overviewGET(new Request('https://private.test/api/overview?source=all&view=fee'))).json();
const {daily:feeDays,...feeSummary}=feeOnly.fee;
assert.deepEqual(feeSummary,overview.fee);
assert.deepEqual(feeDays.sort((a,b)=>a.day.localeCompare(b.day)),(await api.billingReport(new URLSearchParams())).trend);
const dayOverview=await (await api.overviewGET(new Request('https://private.test/api/overview?from=2026-10-31&to=2026-10-31&model=priced-model'))).json();assert.equal(dayOverview.tokens,(await api.billingReport(new URLSearchParams({from:event.day,to:event.day,model:event.model}))).summary.pricedTokens+(await api.billingReport(new URLSearchParams({from:event.day,to:event.day,model:event.model}))).summary.unpricedTokens);assert.ok(dayOverview.activeDays>0);
assert.equal((await api.overviewGET(new Request('https://private.test/api/overview?from=not-a-date'))).status,400);
for(const secret of ['cached_known','source','private task'])assert.ok(!JSON.stringify(publicNow).includes(secret),'Source data must not enter public aggregate: '+secret);
const knownEvent={...syncEvent,id:'known-model',model:'gpt-6.1-sol',input:200,cached:50,output:100,reasoning:20,total:300};
assert.equal((await api.syncPOST(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({events:[knownEvent],device:{id:'local',coverage_start:event.day,coverage_end:event.day},final:true})}))).status,200);
const aggregate=await (await publicAPI.GET()).json();const publicDay=aggregate.days.find(d=>d.day===event.day);
assert.equal(publicDay.models.find(m=>m.name==='gpt-6.1-sol').tokens,300);
const stored=JSON.parse(publicSQL.prepare('SELECT payload FROM public_calendar WHERE id=1').get().payload);
for(const day of aggregate.days){
 for (const row of day.models) assert.deepEqual(Object.keys(row).sort(),['cnyPico','name','tokens','unpricedTokens']);
 assert.equal(day.models.reduce((s,m)=>s+m.tokens,0),day.tokens);
 assert.equal(String(stored.days.find(d=>d.day===day.day).models.reduce((s,m)=>s+BigInt(m.usdPico),BigInt(0))),day.billing.usdPico);
}
assert.ok(aggregate.days.some(d=>d.models.some(m=>m.name==='priced-model')));
assert.ok(aggregate.days.some(d=>d.models.some(m=>m.name==='unknown-model')));
assert.ok(!aggregate.days.some(d=>d.models.some(m=>m.name==='其他模型')));
for(const bad of [{name:''},{name:'bad\nname'},{name:'D:\\private\\key'},{name:'sk-00000000000000000000'},{name:'a'.repeat(101)},{title:'secret'},{device:'internal'},{tokens:-1}]){
 const sent=structuredClone(stored);sent.version=2000;
 Object.assign(sent.days.find(day=>day.models.length).models[0],bad);
 assert.equal((await requestPublic(sent)).status,400);
}
const invalidModel=structuredClone(stored);delete invalidModel.liveFx;delete invalidModel.coverageApproximate;invalidModel.version=2000;invalidModel.days.find(d=>d.day===event.day).usage.models=[{name:'gpt-6.1-sol'}];assert.equal((await requestPublic(invalidModel)).status,400,'Reject nested model fields');
const invalidCounts=structuredClone(stored);delete invalidCounts.liveFx;delete invalidCounts.coverageApproximate;invalidCounts.version=2000;invalidCounts.days.find(d=>d.day===event.day).usage.input++;assert.equal((await requestPublic(invalidCounts)).status,400,'Reject mismatched aggregate counts');
// Legacy payload migration preserves totals and deletes nested secrets from storage as well as responses.
const legacy=JSON.parse(publicSQL.prepare('SELECT payload FROM public_calendar WHERE id=1').get().payload);for(const d of legacy.days)delete d.models;legacy.days[0].usage.models=[{name:'gpt-6.1-sol',device:'secret-device'}];legacy.project='secret-project';
// Migrations boot in a new worker. Rebind after changing a payload outside the versioned writer.
publicSQL.prepare('UPDATE public_calendar SET payload=? WHERE id=1').run(JSON.stringify(legacy));
globalThis.__billingTestPublic.DB=binding(publicSQL);
publicSQL.exec(fs.readFileSync('../public/drizzle/0003_public_aggregate_privacy.sql','utf8'));assert.ok(!publicSQL.prepare('SELECT payload FROM public_calendar WHERE id=1').get().payload.includes('models'),'Migration removes legacy model breakdowns before reads');
const projected=await publicAPI.GET();
assert.ok(!(await projected.text()).includes('secret-project'),'Public GET projects legacy snapshots before responding');
assert.ok(publicSQL.prepare('SELECT payload FROM public_calendar WHERE id=1').get().payload.includes('secret-project'),'GET does not rewrite stored snapshots');
assert.equal(JSON.parse(publicSQL.prepare('SELECT payload FROM fx_cache WHERE id=1').get().payload).rate,'7.200000','Public FX uses its own durable cache');
publicSQL.exec(fs.readFileSync('../public/drizzle/0004_project_public_calendar.sql','utf8'));
const migrated=await (await publicAPI.GET()).json();for(const data of [JSON.stringify(migrated),publicSQL.prepare('SELECT payload FROM public_calendar WHERE id=1').get().payload])for(const secret of ['models','gpt-6.1-sol','secret-device','secret-project'])assert.ok(!data.includes(secret));
assert.deepEqual(migrated.days.reduce((sum,d)=>addTotal(sum,d.billing),emptyTotal()),aggregate.days.reduce((sum,d)=>addTotal(sum,d.billing),emptyTotal()));
insert.run('same-thread-different-day','2026-10-30','2026-10-30T03:00:00Z','sync-thread','private task','','test project','gpt-6.1-sol',1,0,0,0,1);await api.reconcilePublicCalendar();
const multiDay=await (await publicAPI.GET()).json(),dedup=await (await api.overviewGET(new Request('https://private.test/api/overview?source=all'))).json();assert.equal(multiDay.totals.tasks,dedup.tasks);assert.equal(multiDay.totals.projects,dedup.projects);assert.ok(multiDay.totals.tasks<multiDay.days.reduce((sum,d)=>sum+(d.tasks||0),0),'A task appearing on multiple days is counted once overall');
const recentEnd=new Date(today+'T00:00:00Z'),weekday=(recentEnd.getUTCDay()+6)%7;recentEnd.setUTCDate(recentEnd.getUTCDate()-weekday-77);const recentStart=recentEnd.toISOString().slice(0,10);
const recentPublic=multiDay.periods.find(p=>p.key==='recent:'+today),recentPrivate=await (await api.overviewGET(new Request('https://private.test/api/overview?from='+recentStart+'&to='+today))).json();assert.ok(recentPublic,'Public recent-period aggregate exists for the current day');assert.equal(recentPublic.tasks,recentPrivate.tasks);assert.equal(recentPublic.projects,recentPrivate.projects);
insert.run('prior-year-in-range','2025-11-10','2025-11-10T03:00:00Z','','','','','',1,0,0,0,1);insert.run('prior-year-outside','2025-09-01','2025-09-01T03:00:00Z','','','','','',1,0,0,0,1);const data2026=await (await api.dataGET(new Request('https://private.test/api/data?year=2026'))).json();assert.ok(data2026.events.some(e=>e.day==='2025-11-10'),'Activity fetch includes the previous year for a cross-year 12-week view');assert.ok(!data2026.events.some(e=>e.day==='2025-09-01'),'Activity fetch stays bounded');
console.log('PASS: metadata allowlist, independent source filters, exact combined totals/cost, retries and public de-identification');

const catalogFetch=globalThis.fetch;
const catalogUrl='https://models.dev/api.json';
const cost={input:3,cache_read:0.15,output:15};
let offline=false, catalogRequests=0;
globalThis.fetch=async(url,init)=>url===catalogUrl?(catalogRequests++,offline?new Response('',{status:503}):Response.json({openai:{models:{'unknown-model':{cost},'new-model':{cost},'priced-model':{cost},'gpt-6.1-sol':{cost:{input:2,output:10}}}},other:{models:{'auto-new-model':{cost:{input:2,output:6}}}}})):catalogFetch(url,init);

const samples=api.catalogPrices({
 anthropic:{models:{'claude-opus-5-5':{cost:{input:4,cache_read:0.2,output:20}}}},
 google:{models:{'gemini-4-neon':{cost}}},
 gateway:{models:{'org/exact':{cost},'new-provider-model':{cost},ambiguous:{cost}}},
 second:{models:{ambiguous:{cost:{...cost,input:9}},'partial-model':{cost:{input:2,output:6}}}},
},[],['claude-opus-5-5-medium','gemini-4-neon-medium','gateway/org/exact','new-provider-model','ambiguous','partial-model','gemini-4-neon-high','gemini-4-neon-tiered-high'],today,
new Set(['claude-opus-5-5-medium','gemini-4-neon-medium','gemini-4-neon-tiered-high']));
assert.deepEqual(Object.fromEntries(samples.prices.map(p=>[p.model,[p.input,p.cached,p.output]])),{
 'claude-opus-5-5-medium':['4','0.2','20'],
 'gemini-4-neon-medium':['3','0.15','15'],
 'gemini-4-neon-tiered-high':['3','0.15','15'],
 'gateway/org/exact':['3','0.15','15'],
 'new-provider-model':['3','0.15','15'],
 'partial-model':['2','','6'],
});

const synced=await post({action:'sync'});
assert.equal(synced.status,200);
assert.equal(synced.data.updated,1);
assert.equal(synced.data.config.prices.find(p=>p.model==='unknown-model').cached,'0.15');
assert.equal(synced.data.config.prices.find(p=>p.model==='priced-model').source,'自定义');
assert.equal((await post({action:'sync'})).data.updated,0);
const requestsBefore=catalogRequests;await api.syncModelPrices();assert.equal(catalogRequests,requestsBefore,'Same-day unchanged models do not fetch again');
add('new-model-event','new-model');const newSync=await api.syncModelPrices();assert.equal(newSync.updated,1,'New models trigger a same-day refresh');assert.equal((await api.billingConfig()).prices.find(p=>p.model==='new-model').input,'3');

console.log('PASS: new model discovery, provider and Antigravity matching, ambiguity handling, and partial catalog pricing');

const revisionBeforeFailure=(await api.billingConfig()).revision;offline=true;
assert.ok((await post({action:'sync'})).status>=400);
assert.equal((await api.billingConfig()).revision,revisionBeforeFailure);
// Large individually valid events must retain exact picounit pricing when grouped.
for(const [i,input] of [2**52,2**52+1].entries()){
 insert.run('large-'+i,'2026-12-01','2026-12-01T00:00:00Z','large','','','','priced-model',input,0,0,0,input);
}
const largeFilter=new URLSearchParams({from:'2026-12-01',to:'2026-12-01',model:'priced-model'});
const largeOverview=await (await api.overviewGET(new Request('https://private.test/api/overview?'+largeFilter))).json();
assert.deepEqual(largeOverview.fee,(await api.billingReport(largeFilter)).summary);
const usageCalendar=await (await publicAPI.GET(new Request('https://public.test/api/calendar?view=usage'))).json();
const fullCalendar=await (await publicAPI.GET()).json();
assert.deepEqual(usageCalendar.days,fullCalendar.days.map(({day,tokens,billing,usage})=>({day,tokens,billing,usage})));
const dashboardCalendar=await (await publicAPI.GET(new Request('https://public.test/api/calendar?view=dashboard'))).json();
assert.deepEqual(dashboardCalendar.days.map(d=>{const copy={...d};delete copy.models;return copy;}),usageCalendar.days);
assert.deepEqual(dashboardCalendar.totals,fullCalendar.totals);
assert.deepEqual(Object.keys(dashboardCalendar).sort(),['coverage','coverageApproximate','days','totals']);
assert.equal('periods' in usageCalendar,false);
globalThis.fetch=originalFetch;
console.log('PASS: billing arithmetic, effective dates, precision, preview/save, stale writes, atomic concurrency, filters, sync idempotency, public allowlist, migration, and publication retry');

const antigravity = 'antigravity:'+'a'.repeat(64);
const antigravityEvent = {id:antigravity,thread:'antigravity:'+'b'.repeat(64),title:'Synthetic Antigravity task',model:'test-model',
 occurred:'2026-10-31T00:30:00Z',input:50,cached:20,output:10,reasoning:0,total:60};
const antigravityPayload={events:[antigravityEvent],device:{id:'antigravity:'+'c'.repeat(64),coverage_start:event.day,coverage_end:event.day}};
function postUsage(handler,payload){
 return handler(new Request('https://private.test/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}));
}
assert.equal((await postUsage(api.syncPOST,antigravityPayload)).status,400);
assert.equal((await postUsage(api.antigravityPOST,{...antigravityPayload,events:[{...antigravityEvent,content:'local answer'}]})).status,400);
for(let attempt=0;attempt<2;attempt++){
 const response=await postUsage(api.antigravityPOST,antigravityPayload);
 assert.equal(response.status,200);
 assert.equal((await response.json()).source,'antigravity');
}
const sourceReport=await api.usageGET(new Request('https://private.test/api/usage?source=antigravity'));
const antigravityUsage=await sourceReport.json();
assert.equal(antigravityUsage.summary.total,60);
assert.equal(antigravityUsage.summary.reasoning,null);
assert.equal(antigravityUsage.tasks[0].source,'antigravity');
assert.equal((await api.billingReport(new URLSearchParams({source:'antigravity'}))).tasks[0].source,'antigravity');
const codexReport=await api.usageGET(new Request('https://private.test/api/usage?view=report&source=codex&from='+event.day+'&to='+event.day));
assert.equal(codexReport.status,200);
const codexUsage=await codexReport.json();
assert.ok(codexUsage.tasks.length>0);
assert.ok(codexUsage.tasks.every(task=>task.source==='codex'));
// Re-syncing Antigravity with workspace attribution migrates legacy catch-all threads
// into their real workspace project and prunes the empty legacy Antigravity bucket.
const wsSourceKey='local:'+'1'.repeat(24);
assert.equal((await postUsage(api.syncPOST,{
 events:[{...event,id:'codex-ws-1',thread:'codex-ws-thread',title:'Codex workspace task',occurred:event.day+'T04:00:00Z',reasoning:0,project:'Demo Workspace',sourceKey:wsSourceKey,sourceName:'Demo Workspace'}],
 device:{id:'codex-ws-device',name:'Codex WS',coverage_start:event.day,coverage_end:event.day}
})).status,200);
assert.equal((await postUsage(api.antigravityPOST,{
 ...antigravityPayload,
 events:[{...antigravityEvent,project:'Demo Workspace',sourceKey:wsSourceKey,sourceName:'Demo Workspace'}]
})).status,200);
const migratedProjects=(await (await api.dataGET(new Request('https://private.test/api/data?scope=workspace'))).json()).projects;
assert.ok(!migratedProjects.some(p=>p.name==='Antigravity'),'Empty legacy Antigravity project should be pruned after migration');
const demoProject=migratedProjects.find(p=>p.name==='Demo Workspace');
assert.ok(demoProject && demoProject.tasks>=2,'Antigravity thread should merge into the matching Codex workspace project');
const migratedSource=await (await api.usageGET(new Request('https://private.test/api/usage?source=antigravity'))).json();
assert.equal(migratedSource.summary.total,60,'source=antigravity filter remains intact after project migration');
console.log('PASS: Antigravity import, workspace migration, legacy pruning, retry deduplication, metadata validation, and Codex source isolation');

const addDevice=sql.prepare('INSERT INTO devices(id,name,synced_at,coverage_start,coverage_end) VALUES(?,?,?,?,?)');
for(const [id,name] of [['windows-device','Windows fixture'],['测试-device','Mac fixture']]){
 const digest=createHash('sha256').update(JSON.stringify(id)).digest('hex');
 addDevice.run(id,name,'2026-12-04T07:40:00Z','2026-10-27',event.day);
 addDevice.run('antigravity:'+digest,'Antigravity','2026-12-04T07:41:00Z',event.day,event.day);
}
const {devices}=await (await api.dataGET(new Request('https://private.test/api/data?scope=home'))).json();
assert.deepEqual(devices.filter(d=>(d.hostName||d.name).endsWith(' fixture')).map(d=>[d.hostName||d.name,d.client,d.synced_at.slice(11,16)]),[
 ['Windows fixture','Codex','07:40'],['Windows fixture','Antigravity','07:41'],
 ['Mac fixture','Codex','07:40'],['Mac fixture','Antigravity','07:41'],
]);

const model='gemini-4-hydrogen';
const variants=[model+'-medium',model+'-high',model+'-tiered-high'];
const prices=await api.billingConfig();
await api.saveBillingConfig({...prices,prices:[...prices.prices,...variants.map((name,i)=>({
 ...config.prices[0],model:name,input:String(i+1),cached:'0',output:'0',
}))]});
const events=variants.map((name,i)=>({...antigravityEvent,id:'antigravity:'+String(i+1).repeat(64),model:name,input:100,cached:0,output:0,total:100}));
assert.equal((await postUsage(api.antigravityPOST,{...antigravityPayload,events})).status,200);
add('distinct-codex-high',model+'-high');
const modelQuery=new URLSearchParams({model});
const modelBilling=await api.billingReport(modelQuery);
assert.deepEqual(modelBilling.models.map(row=>row.name),[model]);
assert.equal(modelBilling.tasks[0].model,model);
assert.equal(modelBilling.summary.usdPico,'600000000');
assert.equal(modelBilling.summary.pricedTokens,300);
const modelUsage=await (await api.usageGET(new Request('https://private.test/api/usage?'+modelQuery))).json();
assert.deepEqual(modelUsage.models,[{name:model,total:300}]);
assert.ok(modelUsage.availableModels.includes(model+'-high'),'Keep exact model IDs for other clients');
assert.ok(!modelUsage.availableModels.includes(model+'-tiered-high'));
// A literal Codex name can be identical to a raw Antigravity preset.
// Selecting that displayed name must not include the other group's usage.
const exactModel=new URLSearchParams({model:model+'-high'});
const exactUsage=await (await api.usageGET(new Request('https://private.test/api/usage?'+exactModel))).json();
assert.deepEqual(exactUsage.models,[{name:model+'-high',total:event.total}]);
assert.deepEqual(exactUsage.tasks.map(t=>t.source),['codex']);
const exactBilling=await api.billingReport(exactModel);
assert.equal(exactBilling.summary.pricedTokens,event.total);
assert.deepEqual(exactBilling.models.map(row=>row.name),[model+'-high']);
assert.deepEqual(exactBilling.tasks,(await api.billingReport(new URLSearchParams({...Object.fromEntries(exactModel),export:'1'}))).tasks);
const exactOverview=await (await api.overviewGET(new Request('https://private.test/api/overview?'+exactModel))).json();
assert.equal(exactOverview.tokens,event.total);
assert.deepEqual(exactOverview.fee,exactBilling.summary);
const homeModels=await (await api.dataGET(new Request('https://private.test/api/data?scope=home'))).json();
assert.deepEqual(homeModels.models,modelUsage.availableModels);
assert.ok(modelBilling.availablePriceModels.includes(model+'-tiered-high'));
const modelOverview=await (await api.overviewGET(new Request('https://private.test/api/overview?'+modelQuery))).json();
assert.equal(modelOverview.fee.usdPico,modelBilling.summary.usdPico);

console.log('PASS: per-client device matching, model rollup and original prices');

const precisionDay='2026-11-07',precisionModel='fractional-report';
const currentPrices=await api.billingConfig();
await api.saveBillingConfig({...currentPrices,prices:[...currentPrices.prices,
 {model:precisionModel,effective:precisionDay,input:'0.000001',cached:'0',output:'0',source:'自定义',verified:precisionDay},
]});
for(let i=0;i<35;i++){
 const id='precision-'+String(i).padStart(2,'0');
 insert.run(id,precisionDay,precisionDay+'T04:00:00Z',id,'最新标题','', '分页项目',precisionModel,1,0,0,0,1);
}
for(let i=0;i<4;i++)insert.run('repeat-'+i,precisionDay,precisionDay+'T01:00:00Z','precision-00','历史标题','','分页项目',precisionModel,1,0,0,0,1);
const pageQuery=new URLSearchParams({model:precisionModel});
const pageOne=await api.billingReport(pageQuery);
assert.equal(pageOne.taskCount,35);
assert.equal(pageOne.nextOffset,30);
assert.equal(pageOne.tasks.length,30);
assert.equal(pageOne.tasks[0].title,'最新标题');
assert.equal(pageOne.tasks[0].cost.cnyPico,'35','Per-event rounding survives aggregation within one task');
assert.equal(pageOne.models[0].total.cnyPico,'273','Ranking retains per-event rounding');
assert.equal(pageOne.summary.cnyPico,'280','Summary rounds only after summing each day');
const pageTwo=await api.billingReport(new URLSearchParams({...Object.fromEntries(pageQuery),offset:'30'}));
assert.equal(pageTwo.tasks.length,5);
assert.equal(pageTwo.nextOffset,null);
assert.ok(pageTwo.tasks.every(task=>!pageOne.tasks.some(first=>task.id===first.id)));
const exported=await api.billingReport(new URLSearchParams({...Object.fromEntries(pageQuery),export:'1'}));
assert.deepEqual(exported.tasks,pageOne.tasks);
assert.deepEqual(exported.models,pageOne.models);
console.log('PASS: database billing pagination, latest task metadata, exact per-event and daily FX rounding, export parity');

// Round 2 SRE regressions: 1e-6 scientific prices, prototype-key safety, project filter index parity,
// corrupt settings JSON tolerance, malformed config 400s, and trailing slash in PUBLIC_SITE_URL.
const micro=api.catalogPrices({
 openai:{models:{'micro-tier':{cost:{input:0.000001,cache_read:0.000001,output:0.000002}},'too-precise':{cost:{input:0.0000001,output:1}}}}
},[],['micro-tier','too-precise','constructor/toString','__proto__/x'],today);
assert.deepEqual(micro.prices.map(p=>[p.model,p.input,p.cached,p.output]),[['micro-tier','0.000001','0.000001','0.000002']]);
const badCfg=await post({action:'preview',config:null});
assert.equal(badCfg.status,400);
const missingProjBilling=await api.billingReport(new URLSearchParams({project:'does-not-exist'}));
assert.equal(missingProjBilling.taskCount,0);assert.equal(missingProjBilling.summary.pricedTokens,0);
const missingProjUsage=await (await api.usageGET(new Request('https://private.test/api/usage?project=does-not-exist'))).json();
assert.equal(missingProjUsage.summary.tasks,0);assert.deepEqual(missingProjUsage.daily,[]);
const existingProjId=sql.prepare('SELECT id FROM projects LIMIT 1').get()?.id;
if(existingProjId){
 const pBill=await api.billingReport(new URLSearchParams({project:existingProjId}));
 const pBillExp=await api.billingReport(new URLSearchParams({project:existingProjId,export:'1'}));
 assert.deepEqual(pBill.summary,pBillExp.summary);
 const pOver=await (await api.overviewGET(new Request('https://private.test/api/overview?project='+encodeURIComponent(existingProjId)))).json();
 assert.deepEqual(pOver.fee,pBill.summary);
}
sql.prepare("INSERT OR REPLACE INTO settings VALUES('billing_live_fx','{corrupt')").run();
sql.prepare("INSERT OR REPLACE INTO settings VALUES('server_coverage','{corrupt')").run();
const corruptSsr=await api.billingReport(new URLSearchParams(),{preferCachedFx:true});
assert.equal(corruptSsr.liveFx.rate,null);
assert.equal(corruptSsr.fxNeedsRefresh,true);
sql.prepare("DELETE FROM events WHERE id LIKE 'large-%'").run();
globalThis.__billingTestPrivate.PUBLIC_SITE_URL='https://public.test///';
let deliveredUrl='';
globalThis.fetch=async(url,init)=>{deliveredUrl=String(url);return publicAPI.POST(new Request(url,init));};
sql.exec("UPDATE calendar_publication SET status='retry'");
await api.reconcilePublicCalendar();
assert.equal(deliveredUrl,'https://public.test/api/calendar/publish');
globalThis.__billingTestPrivate.PUBLIC_SITE_URL='https://public.test';
globalThis.fetch=realFetch;
console.log('PASS: 1e-6 pricing, project-filter index parity, corrupt settings resilience, 400 validation, and PUBLIC_SITE_URL normalization');
