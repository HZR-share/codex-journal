import {readServerCoverage} from '../../../lib/history-policy';
import {activityYearsQuery,catalog,loadHomeMetadata,loadWorkspaceMetadata} from '../../../lib/projects';
import { addDays } from '../../../lib/journal';
import {syncDevices} from '../../../lib/sync-devices';
import { db,json,errorResponse,safeJsonParse } from '../../../lib/store';
export async function GET(req:Request){try{const params=new URL(req.url).searchParams;
 if(params.get('scope')==='workspace'){
  return json(await loadWorkspaceMetadata());
 }
 if(params.get('scope')==='home'){
  return json(await loadHomeMetadata());
 }
 const year=Number(params.get('year'));if(!Number.isInteger(year)||year<2000||year>new Date().getUTCFullYear()+1)return json({error:'无效年份'},400);
 const from=addDays(`${year}-01-01`,-84),to=addDays(`${year}-12-31`,6),noteFrom=from;
 const [coverage,ev,ns,ds,ys,settingsRows,projects]=await Promise.all([readServerCoverage(),
 db().prepare(`SELECT min(e.id) id, e.day, max(e.occurred) occurred, e.thread, max(e.source) source, max(e.title) title, max(e.summary) summary, coalesce(nullif(max(p.name),''),e.project) project, coalesce(max(p.id),e.project) projectId, e.model, sum(e.input) input, CASE WHEN min(e.cached_known)=1 THEN sum(e.cached) END cached, sum(e.output) output, CASE WHEN min(e.reasoning_known)=1 THEN sum(e.reasoning) END reasoning, sum(e.total) total FROM events e LEFT JOIN thread_projects t ON t.thread=e.thread LEFT JOIN projects p ON p.id=t.project_id WHERE e.day>=? AND e.day<=? GROUP BY e.day,e.thread,e.model,e.project,substr(e.occurred,1,13) ORDER BY occurred`).bind(from,to).all<Record<string,unknown>>(),
 db().prepare('SELECT payload FROM notes WHERE day>=? AND day<=? ORDER BY day').bind(noteFrom,to).all<{payload:string}>(),syncDevices(),activityYearsQuery().all<{year:string}>(),db().prepare("SELECT key,value FROM settings WHERE key='schedule'").all<{key:string;value:string}>(),catalog()]);
 const settingsMap=new Map(settingsRows.results.map(r=>[r.key,safeJsonParse(r.value)]));
 const schedule=settingsMap.get('schedule');
 return json({coverageApproximate:true,coverage,projects,events:ev.results,notes:ns.results.map(n=>JSON.parse(n.payload)),devices:ds,years:ys.results.map(row=>Number(row.year)).reverse(),schedule:schedule||{enabled:false,time:'03:00'},detailsFrom:null});
 }catch(e){return errorResponse(e);}}
