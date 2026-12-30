import {beginLocalSync,localBatch} from './local-sync';
import {reconcileHours} from './legacy-hours';
import {rememberLegacyMaterial} from './writing-material';
import {refreshModelPrices} from './model-price-sync';
import {serverCoverage} from './history-policy';
import {pruneEmptyLegacyProject,registerProjects} from './projects';
import {reconcilePublicCalendar} from './public-calendar';
import {body,cleanUsage,db,errorResponse,json,validDay,writeGuard} from './store';

const antigravityId = /^antigravity:[a-f0-9]{64}$/;
const antigravityFields = new Set(['id','day','thread','title','model','occurred','input','cached','output','reasoning','total','project','sourceKey','sourceName','sourceAlias']);
type Source = 'codex' | 'antigravity';
type RawUsage = Parameters<typeof cleanUsage>[0];

export async function syncUsage(req:Request,source:Source){
 try{
  writeGuard(req);
  const payload=await body(req);
  if(source==='codex'&&payload.action==='beginLocalSync')
   return await beginLocalSync(req,payload.scope,payload.previous,payload.idle);
  if(!Array.isArray(payload.events)||payload.events.length>300)throw Error('每个请求最多 300 条用量记录');
  const device=payload.device;
  if(!device||typeof device!=='object'||Array.isArray(device)||typeof device.id!=='string'||!device.id.trim()||!validDay(device.coverage_start)||!validDay(device.coverage_end)||device.coverage_start>device.coverage_end)throw Error('设备或覆盖日期无效');
  if(source==='antigravity' ? !antigravityId.test(device.id) : /^antigravity:/.test(device.id))throw Error('用量来源标识无效');
  // An incomplete scan may acknowledge the good rows without finalizing
  // coverage, publishing a calendar or changing the device heartbeat.
  const partial=payload.localCheckpoint===true;
  if(partial&&(!payload.localSync||source!=='codex'||payload.final!==false||payload.events.length))
   throw Error('本机同步请求无效');
  const seal=partial||(source==='codex'&&payload.final===true&&payload.events.length===0);
  // An empty Antigravity final writes device coverage before Codex seals.
  const advance=payload.events.length>0||(source==='antigravity'&&payload.final===true);
  const local=payload.localSync===undefined?undefined:await localBatch(req,payload.localSync,seal,advance);
  if(local===null)return json({error:'本机同步已失效，请重新同步'},409);

  let antigravityWorkspaceUpdated=false;
  const incoming = (payload.events as RawUsage[]).map(raw=>{
   if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('用量字段无效');
   if(source==='antigravity'){
    if(!antigravityId.test(String(raw.id))||!antigravityId.test(String(raw.thread))||raw.reasoning!==0||
        Object.keys(raw).some(key=>!antigravityFields.has(key))||
        (raw.project!==undefined&&typeof raw.project!=='string')||
        (raw.sourceKey!==undefined&&typeof raw.sourceKey!=='string')||
        (raw.sourceName!==undefined&&typeof raw.sourceName!=='string')||
        (raw.sourceAlias!==undefined&&typeof raw.sourceAlias!=='boolean'))throw Error('Antigravity 用量字段无效');
    const explicitProject=typeof raw.project==='string'?raw.project.trim():'';
    const hasWorkspace=Boolean((explicitProject&&explicitProject!=='Antigravity')||(typeof raw.sourceKey==='string'&&raw.sourceKey.trim()));
    if(hasWorkspace)antigravityWorkspaceUpdated=true;
    return {event:cleanUsage({...raw,project:hasWorkspace?(explicitProject||'未分类项目'):'Antigravity',summary:''}),raw,hasWorkspace};
   }
   if(/^(?:antigravity|retained):/.test(String(raw.id))||/^antigravity:/.test(String(raw.thread)))throw Error('用量来源标识无效');
   return {event:cleanUsage(raw),raw,hasWorkspace:false};
  });

  const [{events,hours,pending,cleanup}]=await Promise.all([
   reconcileHours(incoming,source),rememberLegacyMaterial(incoming.map(({event})=>event.day))
  ]);
  const registrations:D1PreparedStatement[]=[];
  await registerProjects(events.map(({event,raw,hasWorkspace})=>({
   thread:event.thread,label:event.project,
   sourceKey:(source==='codex'||hasWorkspace)&&typeof raw.sourceKey==='string'?raw.sourceKey:undefined,
   sourceName:source==='antigravity'&&!hasWorkspace?event.project:typeof raw.sourceName==='string'?raw.sourceName:undefined,
   sourceAlias:(source==='antigravity'&&!hasWorkspace)||raw.sourceAlias===true,
   migrateFromLegacySourceKey:source==='antigravity'&&hasWorkspace?'legacy:Antigravity':undefined
  })),local?registrations:undefined);
  const statements=events.map(({event:e})=>db().prepare(`
   INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total,source,reasoning_known)
   SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
   WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key='dual_usage:'||?)
   ON CONFLICT(id) DO UPDATE SET day=excluded.day,occurred=excluded.occurred,
    title=CASE WHEN excluded.title IN ('未命名任务','Antigravity 会话') THEN events.title ELSE excluded.title END,
    summary=coalesce(nullif(excluded.summary,''),events.summary),
    project=CASE WHEN excluded.project='未分类项目' THEN events.project ELSE excluded.project END,
    model=CASE WHEN excluded.model='未知模型' THEN events.model ELSE excluded.model END,
    input=excluded.input,cached=excluded.cached,output=excluded.output,reasoning=excluded.reasoning,total=excluded.total
   WHERE events.source=excluded.source AND (
    events.day IS NOT excluded.day OR events.occurred IS NOT excluded.occurred
    OR (excluded.title NOT IN ('未命名任务','Antigravity 会话') AND events.title IS NOT excluded.title)
    OR (excluded.summary<>'' AND events.summary IS NOT excluded.summary)
    OR (excluded.project<>'未分类项目' AND events.project IS NOT excluded.project)
    OR (excluded.model<>'未知模型' AND events.model IS NOT excluded.model)
    OR events.input IS NOT excluded.input OR events.cached IS NOT excluded.cached
    OR events.output IS NOT excluded.output OR events.reasoning IS NOT excluded.reasoning OR events.total IS NOT excluded.total
   )`)
   .bind(e.id,e.day,e.occurred,e.thread,e.title,e.summary,e.project,e.model,e.input,e.cached,e.output,e.reasoning,e.total,source,Number(source==='codex'),e.id));
  // A legacy hour must migrate atomically. Abort the event batch on partial
  // input instead of double-counting or discarding unmatched anonymous usage.
  statements.push(...pending);
  if(hours.size){
   const keys=JSON.stringify([...hours]);
   const matched=`FROM json_each(?) j JOIN events e ON substr(e.occurred,1,13)=j.value`;
   const mismatch=['input','cached','output','reasoning','total'].map(k=>
    `sum(CASE WHEN e.id LIKE 'retained:%' THEN e.${k} ELSE -e.${k} END)<>0`).join(' OR ');
   statements.push(
    db().prepare(`INSERT INTO settings(key,value) SELECT 'history_restore_mismatch',NULL ${matched}
     WHERE e.source='codex' OR e.id LIKE 'retained:%'
     GROUP BY j.key HAVING count(*) FILTER(WHERE e.id LIKE 'retained:%')=0 OR (${mismatch})`).bind(keys),
    db().prepare(`DELETE FROM events WHERE id IN (SELECT e.id ${matched} WHERE e.id LIKE 'retained:%')`).bind(keys),...cleanup
   );
  }
  // Advance a device's coverage only after all of its batches succeeded.
  const complete=payload.final===true;
  if(complete)statements.push(db().prepare(`
   INSERT INTO devices(id,name,synced_at,coverage_start,coverage_end) VALUES(?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET name=excluded.name,synced_at=excluded.synced_at,
    coverage_start=min(devices.coverage_start,excluded.coverage_start),coverage_end=max(devices.coverage_end,excluded.coverage_end)`)
   .bind(device.id.trim().slice(0,100),source==='antigravity'?'Antigravity':(typeof device.name==='string'&&device.name.trim()?device.name.trim():'我的电脑').slice(0,100),
    new Date().toISOString(),device.coverage_start,device.coverage_end));
  if(local){
   statements.unshift(local.guard,...registrations);
   statements.push(local.position);
  }
  if(statements.length)await db().batch(statements);
  if(antigravityWorkspaceUpdated)await pruneEmptyLegacyProject('legacy:Antigravity');
  if(partial)return json({ok:true,...local?.ack,localCheckpoint:true,accepted:0,complete:false});
  let publication='pending';
  if(complete && !(source==='antigravity' && payload.deferPublication===true)){
   // Coverage and price discovery depend on the committed
   // device batch. Only the calendar requires the resulting prices.
   await Promise.all([
    serverCoverage(),
    refreshModelPrices(),
   ]);
   try{publication=await reconcilePublicCalendar(false);}catch{publication='retry';console.error('公开日历更新失败');}
  }
  return json({ok:true,...local?.ack,accepted:incoming.length,filtered:0,...(pending.length?{staged:pending.length}:{}),complete,publication,...(source==='antigravity'?{source}:{})});
 }catch(error){return errorResponse(error);}
}
