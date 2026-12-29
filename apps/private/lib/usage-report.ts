import {billingRows,billingRowsQuery} from './billing-report';
import {exportSnapshot,requireSnapshot} from './export-snapshot';
import {sourceCondition} from './usage-source';
import {reportModel,reportModelCondition,modelOptionsQuery,displayModels,type ModelOption} from './report-model';
import {readServerCoverage} from './history-policy';
import {monday} from './journal';
import {db,validDay,readBatch,type ReadStatements} from './store';
import {projectJoin} from './projects';

type DailyRow={day:string;tokens:number;input:number;output:number;cached:number|null;reasoning:number|null};
type UsageRankRow={id?:string;name:string;total:number};
type UsageTaskRow={thread:string;title:string;source?:string;project?:string;occurred:string;total:number};
function usageSummary(rows:DailyRow[],tasks:number){
 const days=rows.length;
 let total=0,input=0,output=0;
 let cached:number|null=0,reasoning:number|null=0;
 for(const row of rows){
  total+=row.tokens;
  input+=row.input;
  output+=row.output;
  cached=cached===null||row.cached===null?null:cached+row.cached;
  reasoning=reasoning===null||row.reasoning===null?null:reasoning+row.reasoning;
 }
 return {
  total:days?total:null,input:days?input:null,output:days?output:null,
  cached:days?cached:null,reasoning:days?reasoning:null,days,tasks,
  first:rows[0]?.day??null,last:rows.at(-1)?.day??null,
 };
}

function buildTrend(daily:DailyRow[],grain:'day'|'week'|'month'){
 if(grain==='day')return daily.map(d=>({day:d.day,total:d.tokens}));
 const buckets=new Map<string,number>();
 for(const d of daily){
  const key=grain==='month'?d.day.slice(0,7):monday(d.day);
  buckets.set(key,(buckets.get(key)||0)+d.tokens);
 }
 return [...buckets].sort(([a],[b])=>a.localeCompare(b)).map(([day,total])=>({day,total}));
}

export async function usageReport(q:URLSearchParams){
 const where:string[]=[],args:string[]=[];
 for(const [key,op] of [['from','>='],['to','<=']]){const v=q.get(key);if(v){if(!validDay(v))throw Error('无效日期');where.push('e.day'+op+'?');args.push(v);}}
 if(q.get('from')&&q.get('to')&&q.get('from')!>q.get('to')!)throw Error('日期范围无效');
 if(q.get('project')){const pid=q.get('project')!;where.push('p.id=?','t.project_id=?');args.push(pid,pid);}
 reportModelCondition(q.get('model'),where,args);
 const source=sourceCondition(q,where,args);const filters=where.length?' WHERE '+where.join(' AND '):'';
 const clause=projectJoin+filters;
 const eventClause=q.get('project')?clause:' FROM events e '+filters;
 const offset=Number(q.get('offset')||0);if(!Number.isSafeInteger(offset)||offset<0)throw Error('分页无效');
 const exporting=q.get('export')==='1';
 const run=(s:string)=>db().prepare(s).bind(...args);
 const reportOnly=q.get('view')==='report' && !exporting;
 // Aggregate before looking up display metadata. Only the 30 visible threads
 // need titles and project names. Resolve equal timestamps by the event ID.
 const taskPageSql=`WITH grouped AS MATERIALIZED (
  SELECT e.thread,max(e.occurred) occurred,sum(e.total) total
  ${eventClause}${where.length?' AND':' WHERE'} e.thread<>''
  GROUP BY e.thread
 ), page AS MATERIALIZED (
  SELECT * FROM grouped ORDER BY occurred DESC,thread LIMIT 30 OFFSET ?
 )
 SELECT counts.taskCount,page.thread,m.title,m.source,p.name project,page.occurred,page.total
 FROM (SELECT count(*) taskCount FROM grouped) counts
 LEFT JOIN page ON 1
 LEFT JOIN events m ON m.id=(
  SELECT e.id ${eventClause}${where.length?' AND':' WHERE'} e.thread=page.thread AND e.occurred=page.occurred
  ORDER BY e.id LIMIT 1
 )
 LEFT JOIN thread_projects t ON t.thread=page.thread LEFT JOIN projects p ON p.id=t.project_id
 ORDER BY page.occurred DESC,page.thread`;
 // Batch the rows used by the chart, totals and activity page. During export
 // the fingerprint must describe this very same read, even on page one.
 type PageRow={taskCount:number}&(UsageTaskRow|{thread:null});
 type ReportRows=[UsageRankRow,UsageRankRow,PageRow,ModelOption,DailyRow];
 const projectsSql=q.get('project')
  ? "SELECT coalesce(p.id,e.project) id,coalesce(p.name,e.project) name,sum(e.total) total"+clause+(where.length?' AND':' WHERE')+" e.project<>'' GROUP BY 1,2 ORDER BY total DESC"
  : `WITH by_tp AS (SELECT e.thread,e.project,sum(e.total) total FROM events e${filters}${where.length?' AND':' WHERE'} e.project<>'' GROUP BY e.thread,e.project)
   SELECT coalesce(p.id,e.project) id,coalesce(p.name,e.project) name,sum(e.total) total FROM by_tp e
   LEFT JOIN thread_projects t ON t.thread=e.thread LEFT JOIN projects p ON p.id=t.project_id GROUP BY 1,2 ORDER BY total DESC`;
 const statements:ReadStatements<ReportRows>=[
  run(`SELECT ${reportModel} name,sum(e.total) total`+eventClause+(where.length?' AND':' WHERE')+" e.model<>'' GROUP BY 1 ORDER BY total DESC"),
  run(projectsSql),
  db().prepare(taskPageSql).bind(...args,offset,...args),
  modelOptionsQuery(db()),
  run('SELECT e.day day,sum(e.total) tokens,sum(e.input) input,sum(e.output) output,CASE WHEN min(e.cached_known)=1 THEN sum(e.cached) END cached,CASE WHEN min(e.reasoning_known)=1 THEN sum(e.reasoning) END reasoning'+eventClause+' GROUP BY e.day ORDER BY e.day'),
 ];
 const [rows,authoritativeCoverage]=await Promise.all([
  exporting?readBatch<[...ReportRows,unknown]>([...statements,billingRowsQuery(q)]):readBatch<ReportRows>(statements),
  reportOnly?Promise.resolve([]):readServerCoverage(),
 ]);
 const [models,projects,taskPage,available,daily,snapshotRows]=rows;
 const snapshot=snapshotRows?await exportSnapshot(snapshotRows,q):undefined;
 if(snapshot)requireSnapshot(q.get('snapshot'),snapshot);
 // Count grouped threads even for an empty page. Daily rows include anonymous
 // events, and an unknown component on any day keeps that total unknown.
 const taskCount=taskPage[0].taskCount;
 const tasks:UsageTaskRow[]=[];
 for(const row of taskPage){
  if(row.thread===null)continue;
  const {thread,title,source,project,occurred,total}=row;
  tasks.push({thread,title,source,project,occurred,total});
 }
 const summary=usageSummary(daily,taskCount);
 const report={daily,summary,models,projects,tasks,offset,nextOffset:offset+30<taskCount?offset+30:null,availableModels:displayModels(available)};
 if(reportOnly)return report;
 const span=summary?.first&&summary.last?(Date.parse(summary.last)-Date.parse(summary.first))/86400000:0;
 const grain:'month'|'week'|'day'=span>730?'month':span>90?'week':'day';
 const trend=buildTrend(daily,grain);
 if(snapshot&&q.has('snapshot'))requireSnapshot(snapshot,await exportSnapshot(await billingRows(q),q));
 return {...report,snapshot,source,trend,grain,coverage:authoritativeCoverage.map(r=>({coverage_start:r.start,coverage_end:r.end}))};
}
