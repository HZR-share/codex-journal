import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import test from 'node:test';

const sql=new DatabaseSync(':memory:');
for(const f of fs.readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+f,'utf8'));
let beforeBatch,maxParameters=0,reads=0;
const db={
 prepare(query){
  let args=[];
  return {
   bind(...values){args=values;maxParameters=Math.max(maxParameters,values.length);return this;},
   async first(){reads++;return sql.prepare(query).get(...args)||null;},
   async all(){return {results:sql.prepare(query).all(...args)};},
   async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};},
   execute(){return /^\s*SELECT/i.test(query)?this.all():this.run();}
  };
 },
 async batch(statements){
  const inject=beforeBatch;beforeBatch=null;inject?.();
  sql.exec('BEGIN');
  try{const rows=[];for(const s of statements)rows.push(await s.execute());sql.exec('COMMIT');return rows;}
  catch(e){sql.exec('ROLLBACK');throw e;}
 }
};
globalThis.__projectTransactions={DB:db,PUBLIC_WRITE_KEY:'fixture',PUBLIC_SITE_URL:'https://test.invalid'};
const bundle=await build({stdin:{contents:`
  export {GET,POST} from './app/api/projects/route';
  export {registerProject,initializeProjects,pendingProjectNames,saveProjectName,pruneEmptyLegacyProject} from './lib/projects';
  export {POST as publicationPost} from './app/api/publications/route';
`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'env',setup(b){
 b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'fake'}));
 b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:'export const env=globalThis.__projectTransactions'}));
}}]});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const post=(body,headers={})=>api.POST(new Request('https://test.invalid/api/projects',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}));
const day='2026-11-18';
const original={name:'松风标本册',description:'版本一',pinned:false};
const rename={action:'edit',id:'p-aa11private',name:'清漪采集册',description:'版本二',pinned:true,expected:original};
const merge={action:'merge',id:rename.id,target:'p-bb22target',targetName:'独立归档',expected:original};
const value=(query,...args)=>Object.values(sql.prepare(query).get(...args)||{})[0];
const owner=thread=>value('SELECT project_id FROM thread_projects WHERE thread=?',thread);
const name=id=>value('SELECT name FROM projects WHERE id=?',id);
const history=()=>value('SELECT count(*) FROM project_name_history');
let deliveries;
const oldFetch=globalThis.fetch;
globalThis.fetch=async()=>{deliveries++;return Response.json({ok:true});};
test.beforeEach(()=>{
 sql.exec(`DELETE FROM projects; DELETE FROM project_sources; DELETE FROM thread_projects; DELETE FROM project_name_history;
 DELETE FROM events; DELETE FROM publications; DELETE FROM notes; DELETE FROM settings;
 INSERT INTO projects(id,name,description) VALUES('p-aa11private','松风标本册','版本一'),('p-bb22target','独立归档','');
 INSERT INTO project_sources(source_key,project_id,label,source_name) VALUES('legacy:source','p-aa11private','source','风铃工程底稿');
 INSERT INTO thread_projects VALUES('alpha','p-aa11private');
 INSERT INTO settings VALUES('token_history_before','"2026-10-28"');`);
 sql.prepare('INSERT INTO notes VALUES(?,?,1)').run(day,JSON.stringify({day,title:'记录',body:'记录正文',version:1,history:[]}));
 beforeBatch=null;maxParameters=reads=deliveries=0;
});
test.after(()=>{globalThis.fetch=oldFetch;sql.close();});
async function blocked(term){
 const response=await api.publicationPost(new Request('https://test.invalid/api/publications',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'edit',day,version:0,title:'进度记录',body:'整理了'+term+'的思路。'})}));
 assert.equal(response.status,400);
 assert.doesNotMatch(await response.text(),new RegExp(term));
 assert.equal(deliveries,0);
 assert.equal(value('SELECT count(*) FROM publications'),0);
}
test('write checks precede retention',async()=>{
 assert.equal((await post(rename,{origin:'https://wrong.invalid'})).status,400);
 assert.equal(reads,0);
});
test('manual rename and follow-up pin edit retain only one old name',async()=>{
 assert.equal((await post(rename)).status,200);
 assert.equal((await post({...rename,expected:undefined,pinned:false})).status,200);
 assert.equal(history(),1);
 await blocked('松 风\u200b标本册');
});
test('source metadata stays private even with a different project name',()=>blocked('风铃工程底稿'));
test('a two-character project name is protected',async()=>{
 sql.exec("UPDATE projects SET name='云岫' WHERE id='p-aa11private'");
 await blocked('云岫');
});
test('merge keeps the last name private after deleting the row',async()=>{
 assert.equal((await post(merge)).status,200);
 assert.equal(owner('alpha'),merge.target);
 assert.equal(name(merge.id),undefined);
 await blocked('松风标本册');
});
test('merged private identifier remains protected',async()=>{
 assert.equal((await post(merge)).status,200);
 await blocked('Ｐ-aa11private');
});
test('stale edits preserve newer description and create no history',async()=>{
 sql.exec("UPDATE projects SET description='新版' WHERE id='p-aa11private'");
 assert.equal((await post(rename)).status,409);
 assert.equal(name(rename.id),original.name);
 assert.equal(history(),0);
});
for(const [label,statement] of [
 ['lost target',"DELETE FROM projects WHERE id='p-bb22target'"],
 ['renamed target',"UPDATE projects SET name='另一名称' WHERE id='p-bb22target'"],
 ['modified source',"UPDATE projects SET pinned=1 WHERE id='p-aa11private'"]]){
 test('merge conflicts atomically with '+label,async()=>{
  beforeBatch=()=>sql.exec(statement);
  const response=await post(merge);
  assert.equal(response.status,409);
  assert.equal(owner('alpha'),merge.id);
  assert.equal(value('SELECT project_id FROM project_sources'),merge.id);
  assert.equal(name(merge.id),original.name);
  assert.equal(history(),0);
 });
}
test('500 selected tasks use bounded parameters, 501 are rejected',async()=>{
 const threads=Array.from({length:501},(_,i)=>'choice-'+i);
 const insert=sql.prepare('INSERT INTO thread_projects VALUES(?,?)');
 for(const thread of threads)insert.run(thread,rename.id);
 const split={action:'split',id:rename.id,name:'新项目',threads};
 assert.equal((await post(split)).status,400);
 assert.equal((await post({...split,threads:threads.slice(0,500)})).status,200);
 assert.equal(value('SELECT count(*) FROM thread_projects WHERE project_id=?',owner('choice-0')),500);
 assert.equal(owner('choice-500'),rename.id);
 assert.ok(maxParameters<=15,'too many parameters: '+maxParameters);
});
test('detail shows latest title, deterministic ties, and cumulative totals',async()=>{
 const insert=sql.prepare("INSERT INTO events(id,day,occurred,thread,title,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,'alpha',?,'project','model',5,0,0,0,5)");
 for(const [id,hour,title] of [['prev','01','ZZZ old'],['z','02','latest z'],['a','02','latest a']])insert.run(id,day,day+'T'+hour+':00:00Z',title);
 const res=await api.GET(new Request('https://test.invalid/api/projects?id='+rename.id));
 assert.deepEqual((await res.json()).threads,[{thread:'alpha',title:'latest a',total:15}]);
});
test('registration racing with merge never recreates deleted project',async()=>{
 beforeBatch=()=>sql.exec(`UPDATE project_sources SET project_id='p-bb22target';
 UPDATE thread_projects SET project_id='p-bb22target'; DELETE FROM projects WHERE id='p-aa11private';`);
 await api.registerProject('beta','source','repo:'+'b'.repeat(24));
 assert.equal(name(rename.id),undefined);
 assert.equal(owner('beta'),merge.target);
 assert.equal(value('SELECT count(*) FROM project_sources WHERE project_id<>?',merge.target),0);
});
test('a protected project retains its previous source alias for redaction',async()=>{
 sql.exec("UPDATE projects SET name_origin='manual'");
 await api.registerProject('gamma','source',undefined,'临时笔记标签',true);
 assert.equal(name(rename.id),original.name);
 assert.equal(value('SELECT source_name FROM project_sources'),'临时笔记标签');
 await blocked('风铃工程底稿');
 await blocked('临时笔记标签');
});
test('concurrent manual naming remains protected from a late alias',async()=>{
 beforeBatch=()=>sql.exec("UPDATE projects SET name='保留人工输入',name_origin='manual',name_quality=100");
 await api.registerProject('gamma','source',undefined,'同步提供别名',true);
 assert.equal(name(rename.id),'保留人工输入');
 assert.equal(owner('gamma'),rename.id);
});
test('split rejects a stale source profile without moving a thread',async()=>{
 beforeBatch=()=>sql.exec("UPDATE projects SET description='新版本'");
 const response=await post({action:'split',id:rename.id,name:'新项目',threads:['alpha'],expected:original});
 assert.equal(response.status,409);
 assert.equal(owner('alpha'),rename.id);
 assert.equal(value('SELECT count(*) FROM projects'),2);
});
test('editor can skip project totals while legacy writes return the catalog',async()=>{
 const result=await post({...rename,returnCatalog:false});
 assert.deepEqual(await result.json(),{ok:true});
 const legacy=await post({...rename,expected:undefined});
 assert.equal((await legacy.json()).projects.length,2);
});
test('pruneEmptyLegacyProject never strips project_sources when pinned concurrently',async()=>{
 sql.exec(`INSERT INTO projects(id,name,pinned) VALUES('p-leg','Legacy',0);
  INSERT INTO project_sources(source_key,project_id,label) VALUES('legacy:Test','p-leg','Test');`);
 beforeBatch=()=>sql.exec("UPDATE projects SET pinned=1 WHERE id='p-leg'");
 await api.pruneEmptyLegacyProject('legacy:Test');
 assert.equal(name('p-leg'),'Legacy');
 assert.equal(value("SELECT count(*) FROM project_sources WHERE source_key='legacy:Test'"),1);
});
test('pendingProjectNames bulk query fingerprint matches saveProjectName',async()=>{
 sql.exec("UPDATE projects SET name_origin='auto',name_quality=10,description='' WHERE id='p-aa11private'");
 const pending=await api.pendingProjectNames();
 const item=pending.find(p=>p.id==='p-aa11private');
 assert.ok(item);
 const saved=await api.saveProjectName({id:item.id,fingerprint:item.fingerprint,name:'标本采集项目',description:'整理松风标本资料。'});
 assert.equal(saved.unchanged,false);
});
