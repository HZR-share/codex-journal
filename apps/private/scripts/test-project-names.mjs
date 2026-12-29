import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import fs from 'node:fs';
import {projectName,reviewedNames} from '../lib/project-names.ts';
const sql=new DatabaseSync(':memory:');
for(const file of fs.readdirSync('drizzle').filter(x=>x.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+file,'utf8'));
let firstReads=0;
function prepare(query){
 let args=[];return {bind(...v){args=v;return this;},async first(){firstReads++;return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};}};
}
globalThis.__projectDB={prepare,async batch(statements){sql.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
const bundle=await build({stdin:{contents:"export * from './lib/projects'; export {POST} from './app/api/projects/route'; export {pending,toolDefinitions} from './lib/automation';",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'test-storage',setup(b){b.onResolve({filter:/\/(publications|public-calendar)$/},()=>({path:'reconcile',namespace:'reconcile'}));b.onLoad({filter:/.*/,namespace:'reconcile'},()=>({contents:'export async function reconcilePublications(){} export async function publicationResult(){} export async function reconcilePublicCalendar(){}'}));b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'workers',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env={DB:globalThis.__projectDB};'}));}}]});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
sql.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('token_history_before',JSON.stringify('2026-10-28'));
const post=async b=>{const r=await api.POST(new Request('http://localhost/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}));return {status:r.status,...await r.json()};};
const row=id=>sql.prepare('SELECT * FROM projects WHERE id=?').get(id);
assert.equal(projectName('Codex 手账','local:a').name,'Codex 手账');
assert.equal(projectName('https://github.com/owner-with-hyphens/sample-app-repo.git','legacy:x').name,'sample-app-repo');
assert.equal(projectName('raw','repo:a','full-repo-with-hyphens').name,'full-repo-with-hyphens');
assert.equal(projectName('/Users/private/2026-10','local:a').name,'本地项目整理');
assert.equal(projectName('请帮我安装软件','local:a').name,'本地项目整理');
assert.equal(projectName('raw','site:appgprj_example','我的站点').name,'我的站点');
assert.equal(projectName('VoiceBridge','local:a','我的语音工具',true).name,'我的语音工具');
assert.equal(projectName('github-plugin-foo','local:a').name,'GitHub 仓库连接');
assert.deepEqual(reviewedNames,{});
const snapshot=()=>JSON.stringify(['events','thread_projects','project_sources','notes'].map(t=>sql.prepare('SELECT * FROM '+t).all()));
// Unknown legacy names are protected as potentially manually chosen.
sql.prepare("INSERT INTO projects(id,name) VALUES('legacy-manual','自己起的名称')").run();
assert.equal((await api.previewProjectNames()).changes.length,0);
// Repeated sync, changing titles, better source metadata and older clients.
const source='repo:'+'a'.repeat(24);
firstReads=0;
await api.registerProject('task-1','/Users/private',source);
assert.equal(firstReads,0,'Registration reads the mapping inside the transaction without a separate preflight');
const id=sql.prepare('SELECT project_id FROM thread_projects WHERE thread=?').get('task-1').project_id;
assert.equal(row(id).name,'代码仓库管理');
await api.registerProject('task-1','/Users/private',source,'full-repo-with-hyphens');
assert.equal(row(id).name,'full-repo-with-hyphens');
await api.registerProject('task-1','/Users/private',source);
assert.equal(row(id).name,'full-repo-with-hyphens');
await api.registerProject('task-1','/Users/private',source,'明确别名',true);
assert.equal(row(id).name,'明确别名');
await api.registerProject('task-1','/Users/private',source,'默认仓库名');assert.equal(row(id).name,'明确别名');
await api.registerProject('task-1','/Users/private',source,'新别名',true);assert.equal(row(id).name,'新别名');
await post({action:'edit',id,name:'用户最终名称',description:'',pinned:false});
await api.registerProject('task-1','/Users/private',source,'另一别名',true);assert.equal(row(id).name,'用户最终名称');
await api.registerProject('task-2','/Users/private',source,'full-repo-with-hyphens');
const split=await post({action:'split',id,name:'独立项目',threads:['task-2']});assert.equal(split.status,200);
const splitId=split.projects.find(p=>p.name==='独立项目').id;
await api.registerProject('task-2','/Users/private',source,'new-repo');
assert.equal(sql.prepare("SELECT project_id FROM thread_projects WHERE thread='task-2'").get().project_id,splitId);
assert.equal(row(splitId).name_origin,'manual');
await post({action:'merge',id:splitId,target:id});
assert.equal(sql.prepare("SELECT project_id FROM thread_projects WHERE thread='task-2'").get().project_id,id);
await api.registerProject('task-3','ordinary-project');
const legacyId=sql.prepare("SELECT project_id FROM thread_projects WHERE thread='task-3'").get().project_id;
await api.registerProject('task-3','ordinary-project','local:'+'b'.repeat(24),'Better project');
assert.equal(sql.prepare("SELECT project_id FROM thread_projects WHERE thread='task-3'").get().project_id,legacyId);
assert.equal(row(legacyId).name,'Better project');
console.log('PASS: naming, seven-project backfill, backups, stale previews, identity/statistics preservation, old clients, aliases, manual edits, split and merge.');

// AI naming uses bounded evidence, preserves identity/statistics, and survives sync.
const aiSource='repo:'+'c'.repeat(24);
await api.registerProject('ai-task','opaque-folder',aiSource,'opaque-folder');
const aiId=sql.prepare("SELECT project_id FROM thread_projects WHERE thread='ai-task'").get().project_id;
sql.prepare('INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('ai-event','2026-11-05','2026-11-05T01:00:00Z','ai-task','整理课程学习记录','围绕课程浏览和笔记整理','opaque-folder','model',100,0,10,0,110);
let candidate=(await api.pendingProjectNames()).find(p=>p.id===aiId);
assert.equal(candidate.tasks[0].title,'整理课程学习记录');
assert.ok(candidate.sources.some(s=>s.source_name==='opaque-folder'));
const aiBefore=snapshot();
const aiHistory=sql.prepare('SELECT count(*) n FROM project_name_history').get().n;
await assert.rejects(()=>api.saveProjectName({id:aiId,fingerprint:'stale',name:'课程学习整理'}),/重新读取/);
await assert.rejects(()=>api.saveProjectName({...candidate,name:'opaque-folder'}),/中文/);
assert.equal((await post({action:'saveName',...candidate,name:'课程学习整理',description:'整理课程浏览记录与学习笔记。'})).status,200);
assert.equal(row(aiId).name_origin,'ai');
assert.equal(snapshot(),aiBefore);
assert.equal((await api.saveProjectName({...candidate,name:'课程学习整理'})).unchanged,true);
assert.equal(sql.prepare('SELECT count(*) n FROM project_name_history').get().n,aiHistory+1);
await api.registerProject('ai-task','opaque-folder',aiSource,'opaque-folder');
assert.equal(row(aiId).name,'课程学习整理');
assert.ok(!(await api.pendingProjectNames()).some(p=>p.id===aiId));
await api.registerProject('ai-task','opaque-folder',aiSource,'我指定的别名',true);
assert.equal(row(aiId).name,'我指定的别名');
await assert.rejects(()=>api.saveProjectName({...candidate,name:'新的课程整理'}),/受保护/);
const other=(await api.pendingProjectNames())[0];
assert.ok(other);
await post({action:'edit',id:other.id,name:'手动命名优先',description:'',pinned:false});
await assert.rejects(()=>api.saveProjectName({...other,name:'不应写入的名称'}),/受保护/);
assert.equal(row(other.id).name,'手动命名优先');
await api.registerProject('stale-task','stale-folder','local:'+'d'.repeat(24),'stale-folder');
const staleId=sql.prepare("SELECT project_id FROM thread_projects WHERE thread='stale-task'").get().project_id;
candidate=(await api.pendingProjectNames()).find(p=>p.id===staleId);
sql.prepare('UPDATE project_sources SET source_name=? WHERE project_id=?').run('updated-evidence',staleId);
await assert.rejects(()=>api.saveProjectName({...candidate,name:'资料已更新'}),/重新读取/);
console.log('PASS: AI naming evidence, private writer, stale evidence, retries, history, statistics, manual protection and sync precedence.');

// Naming must remain available on runs with no journal work.
sql.exec('DELETE FROM events; DELETE FROM notes;');
const unattended=await api.pending();
assert.deepEqual(unattended.days,[]);
assert.ok(unattended.projects.some(p=>p.id===staleId));
assert.ok(api.toolDefinitions.some(t=>t.name==='journal_save_project_name'));
console.log('PASS: unattended AI naming runs even without pending journal dates.');

// Description repair also reaches protected names, without replacing custom text.
sql.prepare("INSERT INTO projects(id,name,description,name_origin,name_quality) VALUES('profile-alias','自选名称','项目中的持续探索','alias',100)").run();
let profile=(await api.pendingProjectNames()).find(p=>p.id==='profile-alias');
assert.equal(profile.canRename,false);assert.equal(profile.needsDescription,true);
await assert.rejects(()=>api.saveProjectName({...profile,name:'自动覆盖名字',description:'整理学习记录。'}),/受保护/);
await assert.rejects(()=>api.saveProjectName({...profile,name:profile.currentName,description:'项目中的持续探索'}),/具体/);
const profileBefore=snapshot();
await api.saveProjectName({...profile,name:profile.currentName,description:'根据已有任务整理课程学习记录。'});
assert.equal(row('profile-alias').name,'自选名称');assert.equal(row('profile-alias').name_origin,'alias');
assert.equal(row('profile-alias').description,'根据已有任务整理课程学习记录。');assert.equal(snapshot(),profileBefore);
assert.ok(!(await api.pendingProjectNames()).some(p=>p.id==='profile-alias'));
assert.ok(sql.prepare("SELECT value FROM settings WHERE key LIKE 'project-profile-history:profile-alias:%'").get());
await assert.rejects(()=>api.saveProjectName({...profile,name:profile.currentName,description:'覆盖已整理的说明。'}),/介绍已受保护/);
sql.prepare("INSERT INTO projects(id,name,description,name_origin,name_quality) VALUES('profile-race','固定名称','','manual',100)").run();
profile=(await api.pendingProjectNames()).find(p=>p.id==='profile-race');
sql.prepare("UPDATE projects SET description='用户刚写的新说明' WHERE id='profile-race'").run();
await assert.rejects(()=>api.saveProjectName({...profile,name:profile.currentName,description:'自动整理的说明。'}),/受保护/);
assert.equal(row('profile-race').description,'用户刚写的新说明');
console.log('PASS: specific descriptions, protected aliases/custom descriptions, atomic profile backups and concurrent edits.');

// Compare mixed batches against ordered single registrations in the same
// in-memory fixture. Split mappings must survive both the slow and fast paths.
const k1='repo:'+'e'.repeat(24),k2='repo:'+'f'.repeat(24);
const batches=[
 [
  {thread:'one',label:'group',sourceKey:k1,sourceName:'起始名称'},
  {thread:'two',label:'group',sourceKey:k1,sourceName:'起始名称'},
  {thread:'three',label:'group',sourceKey:k2,sourceName:'另一个来源'},
  {thread:'four',label:'group',sourceKey:k1,sourceAlias:true,sourceName:'首个别名'},
  {thread:'five',label:'group',sourceKey:k2,sourceAlias:true,sourceName:'第二别名'},
  {thread:'six',label:'group',sourceKey:k1,sourceAlias:true,sourceName:'首个别名'},
  {thread:'six',label:'ignored-duplicate',sourceName:'忽略重复线程'}
 ],
 [{thread:'one',label:'group',sourceKey:k1,sourceName:'普通名称'},
  {thread:'two',label:'group',sourceKey:k1,sourceName:'普通名称'},
  {thread:'seven',label:'group',sourceKey:k1,sourceName:'普通名称'}],
 Array.from({length:300},(_,i)=>({thread:'sample-'+i,label:'sample-'+(i%4),sourceName:'样本'+(i%4)}))
];
async function runRegistration(bulk){
 sql.exec('DELETE FROM thread_projects; DELETE FROM project_sources; DELETE FROM project_name_history; DELETE FROM projects;');
 for(const [i,list] of batches.entries()){
  if(i===1){
   sql.exec("INSERT INTO projects(id,name,name_origin) VALUES('manual','保留手工拆分','manual');UPDATE thread_projects SET project_id='manual' WHERE thread='two'");
  }
  if(bulk)await api.registerProjects(list);
  else{
   const seen=new Set();
   for(const e of list){
    if(seen.has(e.thread))continue;
    seen.add(e.thread);
    await api.registerProject(e.thread,e.label,e.sourceKey,e.sourceName,e.sourceAlias);
   }
  }
 }
 assert.equal(sql.prepare("SELECT project_id FROM thread_projects WHERE thread='two'").get().project_id,'manual');
 return ['SELECT * FROM projects ORDER BY id','SELECT * FROM project_sources ORDER BY source_key','SELECT * FROM thread_projects ORDER BY thread',
  'SELECT project_id,previous_name,previous_origin,previous_version,previous_quality,replacement_name FROM project_name_history ORDER BY id'].map(q=>sql.prepare(q).all());
}
const sequential=await runRegistration(false);
assert.deepEqual(await runRegistration(true),sequential,'Source aliases, naming history and thread membership must be identical');
sql.close();
console.log('PASS: 300-entry batches, mixed aliases, priority order and protected split mappings');
