import assert from 'node:assert/strict';
import fs from 'node:fs';
import {initialReadingWithinBudget} from '../lib/initial-reading.ts';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import {taskGroups} from '../lib/journal.ts';
import {exportSnapshot,requireSnapshot} from '../lib/export-snapshot.ts';
const seed={day:'2026-10-31',note:null};
assert.deepEqual(await initialReadingWithinBudget(Promise.resolve(seed)),seed);
assert.equal(await initialReadingWithinBudget(Promise.reject(Error('unavailable'))),null);
assert.equal(await initialReadingWithinBudget(new Promise(()=>{})),null);
const db=new DatabaseSync(':memory:');
for(const file of fs.readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())db.exec(fs.readFileSync('drizzle/'+file,'utf8'));
const batches=[];
const binding={async batch(statements){batches.push(statements.length);return Promise.all(statements.map(stmt=>stmt.all()));},prepare(query){let args=[];return {bind(...values){args=values;return this;},async first(){return db.prepare(query).get(...args)||null;},async all(){return {results:db.prepare(query).all(...args)};},async run(){return {meta:{changes:Number(db.prepare(query).run(...args).changes)}};}};}};
globalThis.__integrityEnv={DB:binding};
const built=await build({stdin:{contents:"export {GET as dataGET} from './app/api/data/route';export {GET as noteGET} from './app/api/notes/route';export {GET as visitorGET} from '../public/app/api/notes/route';export {GET as usageGET} from './app/api/usage/route';export {billingReport} from './lib/billing-report';",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'environment',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env=globalThis.__integrityEnv'}));}}]});
const api=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'));
db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('token_history_before','"2026-10-28"');
const base={id:'one',day:'2026-10-31',occurred:'2026-10-31T04:00:00Z',thread:'same-thread',title:'test',summary:'',project:'test',model:'model-a',input:90,cached:null,output:10,reasoning:null,total:100};
const other={...base,id:'two',model:'model-b',occurred:'2026-10-31T05:00:00Z'};
const grouped=taskGroups([base,other]);assert.equal(grouped.length,1);assert.equal(grouped[0].total,200);assert.equal(grouped[0].model,'多个模型');assert.equal(grouped[0].cached,null);assert.equal(base.total,100,'Grouping cannot mutate the source');
const insert=db.prepare('INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
function add(e){insert.run(e.id,e.day,e.occurred,e.thread,e.title,e.summary,e.project,e.model,e.input,e.cached||0,e.output,e.reasoning||0,e.total);}
add(base);add(other);
db.prepare('INSERT INTO notes(day,payload,version) VALUES(?,?,1)').run(base.day,JSON.stringify({day:base.day,title:'cross-year',body:'',version:1,history:[]}));
const response=await api.dataGET(new Request('https://test/api/data?year=2027'));assert.equal(response.status,200);const data=await response.json();assert.equal(data.events.length,2,'API preserves model rows while task count deduplicates threads');
assert.equal(data.notes[0].title,'cross-year');
const workspace=await (await api.dataGET(new Request('https://test/api/data?scope=workspace'))).json();
assert.deepEqual(workspace,{projects:data.projects,devices:data.devices});

const home=await (await api.dataGET(new Request('https://test/api/data?scope=home'))).json();
assert.deepEqual(home.models,['model-a','model-b']);
for(const key of ['events','notes'])assert.ok(!(key in home));
const selected=await (await api.noteGET(new Request('https://test/api/notes?day='+base.day))).json();
assert.equal(selected.note.title,'cross-year');
assert.deepEqual(selected.projects,['test']);
assert.deepEqual(batches,[2,5,2],'workspace, home and selected day each use one batch for related reads');
assert.ok(!('history' in selected.note));
const versions=await (await api.noteGET(new Request('https://test/api/notes?day='+base.day+'&view=versions'))).json();
assert.deepEqual(versions.note.history,[]);
db.exec('CREATE TABLE public_notes(day TEXT,title TEXT,body TEXT,tokens INTEGER,version INTEGER,deleted INTEGER)');
const publish=db.prepare('INSERT INTO public_notes VALUES(?,?,?,?,?,?)');
publish.run(base.day,'Published title','Published body',100,1,0);
publish.run('2026-11-01','Withdrawn title','Withdrawn body',100,1,1);
for (const query of ['view=index','day='+base.day,'day=2026-11-01']) {
 const visitor=await api.visitorGET(new Request('https://test/api/notes?'+query));
 assert.equal(visitor.status,410);
 assert.equal(visitor.headers.get('cache-control'),'no-store');
 assert.equal(await visitor.text(),'');
}

const first=await (await api.usageGET(new Request('https://test/api/usage?export=1'))).json();
const report=await (await api.usageGET(new Request('https://test/api/usage?view=report'))).json();
assert.deepEqual(batches.slice(-2),[6,5],'only export adds event rows to the atomic read batch');
for(const [key,value] of Object.entries(report))assert.deepEqual(value,first[key]);
assert.ok(!('trend' in report));
assert.equal(first.daily.length,1);assert.equal(first.daily[0].day,'2026-10-31');assert.equal(first.daily[0].tokens,200);assert.equal(first.daily[0].input,180);assert.equal(first.daily[0].output,20);
assert.equal(first.summary.tasks,1);assert.equal(first.summary.total,200);assert.match(first.snapshot,/^[a-f0-9]{64}$/);
let check=await api.usageGET(new Request('https://test/api/usage?export=1&offset=30&snapshot='+first.snapshot));assert.equal(check.status,200,'Same snapshot may span pages');
db.prepare('UPDATE events SET title=? WHERE id=?').run('changed title','one');
check=await api.usageGET(new Request('https://test/api/usage?export=1&offset=30&snapshot='+first.snapshot));assert.equal(check.status,400);assert.match((await check.json()).error,/重新导出/);
const query=new URLSearchParams({export:'1',from:'2026-10-01'}),fingerprint=await exportSnapshot([base],query);
assert.equal(await exportSnapshot([base],new URLSearchParams({from:'2026-10-01',offset:'30',snapshot:fingerprint,export:'1'})),fingerprint);
assert.throws(()=>requireSnapshot(fingerprint,'changed'),/重新导出/);
const invalid=await api.usageGET(new Request('https://test/api/usage?from=2026-11-02&to=2026-10-01'));assert.equal(invalid.status,400);
const nonexistent=await api.usageGET(new Request('https://test/api/usage?from=2026-02-30'));assert.equal(nonexistent.status,400);
db.prepare('UPDATE events SET cached_known=0,reasoning_known=0 WHERE id=?').run('one');
const unknownDaily=await (await api.usageGET(new Request('https://test/api/usage'))).json();assert.equal(unknownDaily.daily[0].cached,null);assert.equal(unknownDaily.daily[0].reasoning,null);
const excluded=await (await api.usageGET(new Request('https://test/api/usage?from=2027-01-01'))).json();assert.deepEqual(excluded.daily,[]);
// Metadata must come from one matching event, even when timestamps tie.
db.exec('DELETE FROM events');
add({...base,id:'z-old',title:'ZZZ old',model:'model-a'});
add({...other,id:'b-new',title:'Z tie',model:'model-a'});
add({...other,id:'a-new',title:'A latest',model:'model-a'});
add({...other,id:'0-excluded',title:'Wrong model',model:'model-b'});
db.exec("UPDATE events SET source='antigravity' WHERE id='z-old'");
for(let i=0;i<35;i++)add({...base,id:'fill-'+i,thread:'fill-'+i,title:'filler'});
add({...base,id:'anonymous',thread:''});
const pageOf=async tail=>{const r=await api.usageGET(new Request('https://test/api/usage?view=report&model=model-a'+tail));assert.equal(r.status,200);return r.json();};
const p1=await pageOf('&offset=0'),p2=await pageOf('&offset=30');
assert.deepEqual(p1.tasks[0],{thread:'same-thread',title:'A latest',source:'codex',project:null,occurred:other.occurred,total:300});
assert.equal(p1.summary.tasks,36);assert.equal(p1.nextOffset,30);assert.equal(p2.nextOffset,null);
assert.equal(new Set([...p1.tasks,...p2.tasks].map(t=>t.thread)).size,36);
assert.deepEqual((await pageOf('&offset=60')).tasks,[]);
db.exec("INSERT INTO projects(id,name) VALUES('usage-project','Usage Project'); INSERT INTO thread_projects VALUES('same-thread','usage-project')");
const filtered=await pageOf('&project=usage-project&source=antigravity');
assert.deepEqual(filtered.tasks,[{thread:'same-thread',title:'ZZZ old',source:'antigravity',project:'Usage Project',occurred:base.occurred,total:100}]);
console.log('PASS: latest matching task metadata, timestamp ties, source/project filters and disjoint usage pages');
console.log('PASS: model-independent task groups, nulls, cross-year notes, stable exports, metadata invalidation and strict date ranges');

assert.deepEqual(excluded.summary,{total:null,input:null,output:null,cached:null,reasoning:null,days:0,tasks:0,first:null,last:null});
assert.deepEqual((await pageOf('&offset=60')).summary,p1.summary);
add({...base,id:'next-day',day:'2026-11-01',occurred:'2026-11-01T00:00:00Z'});
db.exec("UPDATE events SET cached_known=0 WHERE id='next-day'; UPDATE events SET reasoning_known=0 WHERE id='anonymous'");
assert.deepEqual((await pageOf('')).summary,{total:4000,input:3600,output:400,cached:null,reasoning:null,days:2,tasks:36,first:'2026-10-31',last:'2026-11-01'});
db.exec("DELETE FROM events WHERE thread<>''");
const anonymousOnly=await pageOf('');
assert.equal(anonymousOnly.summary.total,100);
assert.equal(anonymousOnly.summary.tasks,0);
assert.deepEqual(anonymousOnly.tasks,[]);
console.log('PASS: empty and out-of-range pages, cross-day totals, unknown components and anonymous-only activity');

// Indexed option walks must visit every actual year and every distinct
// source/model boundary, including a source with only anonymous records.
db.exec('DELETE FROM events; DELETE FROM thread_projects; DELETE FROM projects');
const metadata=async()=>await (await api.dataGET(new Request('https://test/api/data?scope=home'))).json();
const empty=await metadata();
assert.deepEqual(empty.models,[]);
assert.deepEqual(empty.years,[]);
const options=[
 ['2020-02-29','antigravity',''],['2020-12-31','codex','raw-high'],
 ['2023-01-01','antigravity','raw-high'],['2023-12-31','antigravity','raw-medium'],
 ['2026-01-01','codex','工具模型'],['2026-10-01','codex','工具模型'],
 ['2026-10-02','codex','Audio'],['2026-10-03','codex','']
];
for(const [i,[day,source,model]] of options.entries()){
 const id='option'+i;
 add({...base,id,day,occurred:day+'T00:00:00Z',thread:'thread'+i,model});
 db.prepare('UPDATE events SET source=? WHERE id=?').run(source,id);
}
db.exec("INSERT INTO projects(id,name) VALUES('p1','first'),('p2','second'); INSERT INTO thread_projects(thread,project_id) VALUES('thread0','p1'),('thread4','p1'),('empty_thread','p1')");
const sparse=await metadata();
assert.deepEqual(sparse.years,[2020,2023,2026]);
assert.deepEqual(sparse.models,['Audio','raw','raw-high','工具模型']);
assert.deepEqual(sparse.projects.map(p=>[p.id,p.total,p.tasks,p.last_active]),[['p1',200,2,'2026-01-01T00:00:00Z'],['p2',0,0,null]]);
const annual=await (await api.dataGET(new Request('https://test/api/data?year=2026'))).json();
assert.deepEqual(annual.years,[2026,2023,2020]);
console.log('PASS: sparse activity years, grouped model presets, empty labels and projects without activity');
db.close();
