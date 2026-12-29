import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';

const db=new DatabaseSync(':memory:');
for(const file of fs.readdirSync('drizzle').filter(x=>x.endsWith('.sql')).sort())db.exec(fs.readFileSync('drizzle/'+file,'utf8'));
let hideSaved=false,reads=[];
const prepare=query=>{
 const stmt=db.prepare(query);
 let args=[];
 return {
  bind(...v){args=v;return this;},
  async first(){
   if(hideSaved && query==='SELECT payload FROM notes WHERE day=?' && db.prepare('SELECT count(*) n FROM notes').get().n) return null;
   return stmt.get(...args)??null;
  },
  async all(){reads.push(query);return {results:stmt.all(...args)};},
  async run(){return {meta:{changes:stmt.run(...args).changes}};}
 };
};
globalThis.__qa={DB:{prepare,async batch(statements){return Promise.all(statements.map(s=>s.run()));}}};
const compiled=await build({stdin:{resolveDir:process.cwd(),contents:`
 export {POST as route} from './app/api/automation/route';
 export {POST as mcp} from './app/mcp/route';
 export {syncUsage} from './lib/sync-usage';
`},bundle:true,write:false,platform:'node',format:'esm',plugins:[
 {name:'local',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'qa'}));
  b.onLoad({filter:/.*/,namespace:'qa'},()=>({contents:'export const env=globalThis.__qa;'}));}}
]});
const api=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const request=b=>new Request('https://example.invalid/api/automation',{method:'POST',body:JSON.stringify(b),headers:{'content-type':'application/json'}});
const call=async(action,args={},ok=true)=>{
 const r=await api.route(request({compact:true,action,...args}));
 const json=await r.json();
 assert.equal(r.ok,ok,JSON.stringify(json).slice(0,200));
 return json;
};
const rpc=async(name,args)=>{
 const r=await api.mcp(request({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{...args,compact:true}}}));
 const {result}=await r.json();
 assert.ok(!result.isError,JSON.stringify(result).slice(0,150));
 return JSON.parse(result.content[0].text);
};
const insertSetting=db.prepare('INSERT INTO settings VALUES(?,?)');
insertSetting.run('public_enabled','false');
insertSetting.run('token_history_before','"2026-10-28"');
const day='2026-11-16';
const add=db.prepare('INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,?,?,?,?,?,?,0,0,0,?)');
const addTask=(i,title='整理日历',summary='',thread='internal-thread-'+i,total=10000)=>add.run('row'+i,day,day+'T00:00:00Z',thread,title,summary,'测试项目','gpt-6-astra',total,total);
const payload=()=>db.prepare('SELECT payload FROM notes WHERE day=?').get(day)?.payload;
const empty={projects:[],days:[]};
const sample={};
sample.empty=await call('pending');
assert.deepEqual(sample.empty,empty);
assert.deepEqual(await rpc('journal_pending',{}),empty);
// Confirming an already suitable auto-name must resolve the pending item.
db.exec("INSERT INTO projects(id,name,description,name_origin,name_quality) VALUES('accepted','日历整理','整理日历记录。','auto',40)");
const accepted=(await call('pending')).projects[0];
assert.ok(accepted.canRename && !accepted.needsDescription);
const confirmName={id:accepted.id,name:accepted.currentName,description:accepted.currentDescription,fingerprint:accepted.fingerprint};
await call('saveProjectName',{...confirmName,description:'更改自定义介绍。'},false);
await call('saveProjectName',{...confirmName,fingerprint:'stale'},false);
assert.equal((await call('saveProjectName',confirmName)).verified,true);
assert.deepEqual(await call('pending'),empty);
assert.equal((await call('saveProjectName',confirmName)).unchanged,true);
db.exec("INSERT INTO projects(id,name) VALUES('protected','手动名称')");
const pending=await call('pending');
assert.equal(pending.projects[0].canRename,false);
assert.deepEqual(pending.days,[]);
const project=pending.projects[0];
const profile={id:project.id,fingerprint:project.fingerprint,name:'手动名称',description:'根据演示记录整理日历数据。'};
await call('saveProjectName',{...profile,name:'篡改'},false);
addTask(0);
reads=[];
sample.projects=await call('pending');
assert.ok(!reads.some(q=>q.includes('json_group_array')),'project queue does not scan journal days');
assert.deepEqual(sample.projects.days,[]);
sample.projectReceipt=await rpc('journal_save_project_name',profile);
assert.equal(sample.projectReceipt.verified,true);
assert.equal(sample.projectReceipt.id,'protected');
const first=(await rpc('journal_pending',{})).days[0];
assert.deepEqual(first.tasks,[{title:'整理日历',project:'测试项目'}]);
const save=d=>({day:d.day,fingerprint:d.fingerprint,expectedVersion:d.expectedVersion,title:'整理日历',body:'检查了日历的日期显示。'});
const receipt=await rpc('journal_save_draft',save(first));
assert.deepEqual(receipt,{day,verified:true,version:1,destination:'note',unchanged:false});
sample.noteReceipt=receipt;
const initial=payload();
const event={id:'additional',thread:'internal-thread-0',title:'整理日历',summary:'',project:'测试项目',model:'gpt-6-astra',occurred:day+'T01:00:00Z',total:2000,input:2000,output:0,cached:0,reasoning:0};
const upload=async e=>{
 const r=await api.syncUsage(request({events:[e],device:{id:'example',coverage_start:day,coverage_end:day},final:false}),'codex');
 assert.equal((await r.json()).accepted,1);
 // A previously unseen local source is named before writing material is read.
 const work=await call('pending');
 for(const p of work.projects) await call('saveProjectName',{id:p.id,fingerprint:p.fingerprint,name:p.currentName,description:'跟踪演示任务的用量。'});
};
for(let i=0;i<2;i++){
 await upload(event);
 assert.deepEqual(await call('pending'),empty);
 assert.equal(payload(),initial);
 const totals=db.prepare('SELECT count(distinct thread) tasks,sum(total) tokens FROM events').get();
 assert.deepEqual({...totals},{tasks:1,tokens:12000});
}
addTask(1);
assert.equal(db.prepare('SELECT count(distinct thread) n FROM events').get().n,2);
assert.deepEqual(await call('pending'),empty,'writing deduplication must not merge stored threads');
await upload({...event,summary:'修复了日期显示。'});
const next=(await call('pending')).days[0];
assert.equal(next.tasks.length,2);
await call('save',save(first),false);
await call('save',{...save(next),expectedVersion:0},false);
const candidate=await call('save',save(next));
assert.equal(candidate.destination,'candidate');
const note=(await call('read',{day})).note;
assert.equal(note.version,2);
assert.equal(note.candidate.body,save(next).body);
assert.equal(note.body,JSON.parse(initial).body);
db.prepare('UPDATE notes SET payload=?').run(JSON.stringify({...note,requested:true,source:'manual',body:'人工正文'}));
const manual=(await call('pending')).days[0];
const rewritten=await call('save',{...save(manual),body:'手动请求后的候选。'});
assert.equal(rewritten.destination,'candidate');
assert.equal(JSON.parse(payload()).body,'人工正文');
assert.equal(JSON.parse(payload()).candidate.body,'手动请求后的候选。');

// Verify an original, unmodified fingerprint across both paths, then upload only usage.
db.exec("DELETE FROM events; DELETE FROM notes; DELETE FROM projects; DELETE FROM project_sources; DELETE FROM thread_projects");
addTask(0);
const legacy=db.prepare('SELECT thread,max(title) title,max(summary) summary,project,sum(total) total FROM events GROUP BY thread,project ORDER BY thread,project').all();
const fp=createHash('sha256').update(JSON.stringify(legacy)).digest('hex');
const old={day,title:'现有',body:'原版人工正文',version:8,source:'manual',history:[],fingerprint:fp};
db.prepare('INSERT INTO notes VALUES(?,?,8)').run(day,JSON.stringify(old));
assert.deepEqual(await call('pending'),empty);
assert.deepEqual((await call('pending',{compact:false})).days,[]);
await upload(event);
assert.deepEqual((await call('pending')).days,[]);
assert.deepEqual(JSON.parse(payload()),old);
await upload({...event,summary:'新增实际结果。'});
assert.equal((await call('pending')).days.length,1);

db.exec('DELETE FROM events; DELETE FROM notes; DELETE FROM projects; DELETE FROM thread_projects');
for(let i=0;i<19;i++)addTask(i,'梳理第 '+i+' 个项目的用量');
sample.nineteen=await call('pending');
sample.full=await call('pending',{compact:false});
assert.equal(sample.full.days[0].tasks.length,19);
assert.equal(sample.full.days[0].tasks[0].total,10000);
assert.doesNotMatch(JSON.stringify(sample.nineteen),/internal-thread|total|10000|previousNote/);
for(let i=19;i<118;i++)addTask(i,'任务 '+i,'摘要'.repeat(600)+i);
const large=(await call('pending')).days[0];
assert.ok(large.nextOffset);
await call('save',save(large),false);
let page=large;
const collected=[...large.tasks];
while(page.nextOffset){
 const args={day,offset:page.nextOffset,fingerprint:large.fingerprint};
 page=(await rpc('journal_pending',args)).days[0];
 collected.push(...page.tasks);
}
assert.equal(page.reviewed,118);
assert.equal(new Set(collected.map(x=>x.title)).size,118);
assert.equal((await call('save',{...save(large),reviewed:page.reviewed})).verified,true);
assert.equal((await call('pending')).days.length,0);
db.exec('DELETE FROM notes');
hideSaved=true;
const error=await call('save',{...save(large),reviewed:page.reviewed},false);
assert.match(error.error,/核验/);
if(process.env.QA_SAMPLE_FILE)fs.writeFileSync(process.env.QA_SAMPLE_FILE,JSON.stringify(sample));
console.log('PASS compact API and MCP, project protection, saved versions, 10k + 2k replay, manual candidates, legacy baseline, 118-task pagination and failed read-back');
db.close();

