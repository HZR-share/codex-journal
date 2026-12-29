import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
const sql=new DatabaseSync(':memory:');
for(const f of fs.readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+f,'utf8'));
globalThis.__projectSafety={DB:{prepare(query){let args=[];return {bind(...values){args=values;return this;},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};}};},async batch(statements){sql.exec('BEGIN');try{const result=[];for(const stmt of statements)result.push(await stmt.run());sql.exec('COMMIT');return result;}catch(e){sql.exec('ROLLBACK');throw e;}}}};
const compiled=await build({stdin:{contents:"export {POST} from './app/api/projects/route'",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'test-env',setup(b){b.onResolve({filter:/^cloudflare:workers$/},()=>({path:'env',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const env=globalThis.__projectSafety'}));}}]});
const {POST}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
sql.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('token_history_before',JSON.stringify('2026-10-28'));
for(const id of ['a','b'])sql.prepare('INSERT INTO projects(id,name) VALUES(?,?)').run(id,id);
for(const [thread,project] of [['one','a'],['two','a'],['other','b']])sql.prepare('INSERT INTO thread_projects(thread,project_id) VALUES(?,?)').run(thread,project);
async function split(threads){return POST(new Request('https://test.invalid/api/projects',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'split',id:'a',name:'New project',threads})}));}
for(const threads of [['one','other'],['one','missing'],['one','one']]){assert.equal((await split(threads)).status,400);assert.equal(sql.prepare('SELECT count(*) n FROM projects').get().n,2);assert.equal(sql.prepare("SELECT project_id FROM thread_projects WHERE thread='one'").get().project_id,'a');}
assert.equal((await split(['one','two'])).status,200);
const project=sql.prepare("SELECT project_id FROM thread_projects WHERE thread='one'").get().project_id;
assert.notEqual(project,'a');assert.equal(sql.prepare("SELECT project_id FROM thread_projects WHERE thread='two'").get().project_id,project);
assert.equal((await split(['one'])).status,400);assert.equal(sql.prepare('SELECT count(*) n FROM projects').get().n,3);
console.log('PASS: mixed, missing, duplicate and stale task selections create no project; valid selection moves exactly the selected tasks atomically.');
