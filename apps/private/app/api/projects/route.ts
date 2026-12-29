import {db,json,body,writeGuard,errorResponse} from '../../../lib/store';
import {catalog,initializeProjects,previewProjectNames,applyProjectNames,pendingProjectNames,saveProjectName,projectNamingGuidance} from '../../../lib/projects';

export async function GET(req:Request){
 try{
  const id=new URL(req.url).searchParams.get('id');
  if(!id)return json({projects:await catalog(),sources:[],threads:[]});
  const [sources,threads]=await Promise.all([
   db().prepare('SELECT source_key,label FROM project_sources WHERE project_id=? ORDER BY source_key').bind(id).all(),
   db().prepare(`WITH totals AS (
    SELECT t.thread,max(e.occurred) occurred,sum(e.total) total FROM thread_projects t
    JOIN events e ON e.thread=t.thread WHERE t.project_id=? GROUP BY t.thread
   )
   SELECT t.thread,(SELECT e.title FROM events e
    WHERE (CASE WHEN e.thread='' THEN e.id ELSE e.thread END)=t.thread
      AND e.thread=t.thread AND e.occurred=t.occurred ORDER BY e.id LIMIT 1) title,t.total
    FROM totals t ORDER BY t.occurred DESC,t.thread`).bind(id).all(),
  ]);
  return json({sources:sources.results,threads:threads.results});
 }catch(e){return errorResponse(e);}
}

// Older clients send only the project ID. The current editor also sends the
// original profile, so another editor's changes invalidate a stale dialog.
function projectGuard(id:string,expected:unknown){
 if(expected===undefined)return {where:'id=?',args:[id]};
 const profile=expected as {name?:unknown;description?:unknown;pinned?:unknown}|null;
 if(!profile||typeof profile.name!=='string'||typeof profile.description!=='string'||typeof profile.pinned!=='boolean'){
  throw Error('项目版本无效，请刷新');
 }
 return {where:'id=? AND name=? AND description=? AND pinned=?',args:[id,profile.name,profile.description,Number(profile.pinned)]};
}
const conflict=()=>json({error:'项目已有变化，请刷新并重新确认。'},409);
const historyInsert='INSERT INTO project_name_history(project_id,previous_name,previous_origin,previous_version,previous_quality,replacement_name,changed_at)';

export async function POST(req:Request){
 try{
  writeGuard(req);
  const b=await body(req);
  if(!b||typeof b.action!=='string')throw Error('无效操作');
  if(b.action==='pendingNames')return json({projects:await pendingProjectNames(),guidance:projectNamingGuidance});
  if(b.action==='previewNames')return json(await previewProjectNames());

  if(b.action==='saveName')return json(await saveProjectName(b));
  if(b.action==='applyNames')return json({...await applyProjectNames(String(b.fingerprint||'')),projects:await catalog()});
  if(b.action==='initialize')await initializeProjects();
  else {
   if(typeof b.id!=='string'||!b.id)return json({error:'项目不存在'},400);
   const {where,args}=projectGuard(b.id,b.expected);
   if(b.action==='edit'){
    const name=String(b.name||'').trim(),description=String(b.description||'').trim();
    if(!name||name.length>60||description.length>180)return json({error:'项目名称或说明长度无效'},400);
    const [,update]=await db().batch([
     db().prepare(`${historyInsert} SELECT id,name,name_origin,naming_version,name_quality,?,?
      FROM projects WHERE ${where} AND name<>?`).bind(name,new Date().toISOString(),...args,name),
     db().prepare(`UPDATE projects SET name=?,description=?,pinned=?,name_origin='manual',naming_version=1,name_quality=100
      WHERE ${where}`).bind(name,description,b.pinned?1:0,...args)
    ]);
    if(update.meta.changes!==1)return conflict();
   }else if(b.action==='merge'){
    if(typeof b.target!=='string'||!b.target||b.id===b.target||
       (b.targetName!==undefined&&typeof b.targetName!=='string'))return json({error:'目标项目无效'},400);
    const targetWhere=b.targetName===undefined?'id=?':'id=? AND name=?';
    const targetArgs=b.targetName===undefined?[b.target]:[b.target,b.targetName];
    // Every statement checks the same two rows inside the transaction.
    // Neither profile changes until the final delete, including on conflicts.
    const both=`EXISTS(SELECT 1 FROM projects WHERE ${where}) AND EXISTS(SELECT 1 FROM projects WHERE ${targetWhere})`;
    const guardArgs=[...args,...targetArgs];
    const result=await db().batch([
     db().prepare(`${historyInsert} SELECT id,name,name_origin,naming_version,name_quality,
      (SELECT name FROM projects WHERE id=?),? FROM projects WHERE id=? AND ${both}`)
      .bind(b.target,new Date().toISOString(),b.id,...guardArgs),
     db().prepare(`UPDATE thread_projects SET project_id=? WHERE project_id=? AND ${both}`).bind(b.target,b.id,...guardArgs),
     db().prepare(`UPDATE project_sources SET project_id=? WHERE project_id=? AND ${both}`).bind(b.target,b.id,...guardArgs),
     db().prepare(`DELETE FROM projects WHERE id=? AND ${both}`).bind(b.id,...guardArgs)
    ]);
    if(result[3].meta.changes!==1)return conflict();
   }else if(b.action==='split'){
    const name=String(b.name||'').trim();
    if(!name||name.length>60||!Array.isArray(b.threads)||!b.threads.length||b.threads.length>500||
       b.threads.some((x:unknown)=>typeof x!=='string'||!x))throw Error('请选择任务并填写项目名称');
    const threads=b.threads as string[];
    if(new Set(threads).size!==threads.length)throw Error('任务选择重复，请重新选择');
    const id='p-'+crypto.randomUUID(),selection=JSON.stringify(threads);
    const belongs='project_id=? AND thread IN (SELECT value FROM json_each(?))';
    const result=await db().batch([
     db().prepare(`INSERT INTO projects(id,name,description,color,name_origin,naming_version,name_quality)
      SELECT ?,?,?,?,'manual',1,100 FROM projects WHERE ${where}
       AND (SELECT count(*) FROM thread_projects WHERE ${belongs})=?`)
      .bind(id,name,'从已有项目整理的任务',Date.now()%6,...args,b.id,selection,threads.length),
     db().prepare(`UPDATE thread_projects SET project_id=? WHERE ${belongs} AND EXISTS(SELECT 1 FROM projects WHERE id=?)`)
      .bind(id,b.id,selection,id)
    ]);
    if(result[0].meta.changes!==1){
     if(b.expected!==undefined)return json({error:'项目或任务归属已有变化，请重新核对后拆分。'},409);
     throw Error('项目或任务归属已有变化，请刷新项目后重新选择');
    }
    if(result[1].meta.changes!==threads.length)throw Error('任务归类数量不一致');
   }else throw Error('无效操作');
  }
  return b.returnCatalog===false ? json({ok:true}) : json({projects:await catalog()});
 }catch(e){return errorResponse(e);}
}
