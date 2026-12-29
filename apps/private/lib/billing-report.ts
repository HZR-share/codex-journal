import {exportSnapshot,requireSnapshot} from './export-snapshot';
import {sourceCondition} from './usage-source';
import {reportModel,reportModelCondition,reportModelName,reportModelOptions,modelOptionsQuery,type ModelOption} from './report-model';
import {db,validDay,readBatch,type ReadStatements} from './store';
import {projectJoin} from './projects';
import {billingContextForSsr,billingSnapshot,initialPrices,readBillingFx} from './billing';
import {currentCny,isFxFresh} from './live-fx';
import {dayKey} from './journal';
import {readServerCoverage} from './history-policy';
import {decimalMicro,eventPrice,priceEvent,addTotal,emptyTotal,type BillingConfig,type BillingTotal,type BillingEvent} from './billing-core';
type Row=BillingEvent & {id:string;source:string;thread:string;title:string;projectId:string;project:string;occurred:string;reportModel:string};
type MutableTotal={usd:bigint;cny:bigint;roundingLoss:bigint;pricedTokens:number;unpricedTokens:number;cnyTokens:number};
const emptyMutable=():MutableTotal=>({usd:BigInt(0),cny:BigInt(0),roundingLoss:BigInt(0),pricedTokens:0,unpricedTokens:0,cnyTokens:0});
function addMutable(acc:MutableTotal,cost:BillingTotal){
 acc.usd+=BigInt(cost.usdPico);
 acc.cny+=BigInt(cost.cnyPico);
 acc.pricedTokens+=cost.pricedTokens;
 acc.unpricedTokens+=cost.unpricedTokens;
 acc.cnyTokens+=cost.cnyTokens;
}
const toBillingTotal=(acc:MutableTotal):BillingTotal=>({
 usdPico:String(acc.usd),cnyPico:String(acc.cny),
 pricedTokens:acc.pricedTokens,unpricedTokens:acc.unpricedTokens,cnyTokens:acc.cnyTokens
});
function billingFilter(q:URLSearchParams){
 const where:string[]=[],args:string[]=[];
 for(const [key,op] of [['from','>='],['to','<=']]){const value=q.get(key);if(value){if(!validDay(value))throw Error('日期无效');where.push('e.day'+op+'?');args.push(value);}}
 if(q.get('from')&&q.get('to')&&q.get('from')!>q.get('to')!)throw Error('日期范围无效');
 if(q.get('project')){const pid=q.get('project')!;where.push('p.id=?','t.project_id=?');args.push(pid,pid);}
 reportModelCondition(q.get('model'),where,args);
 sourceCondition(q,where,args);
 return {clause:where.length?' WHERE '+where.join(' AND '):'',args};
}
export function billingRowsQuery(q:URLSearchParams,fullSnapshot=true){
 const {clause,args}=billingFilter(q);
 const columns=fullSnapshot?'e.*':'e.id,e.source,e.day,e.occurred,e.thread,e.title,e.model,e.input,e.cached,e.output,e.total,e.cached_known';
 const sql="SELECT "+columns+",coalesce(p.id,'') projectId,coalesce(p.name,e.project) project,"+reportModel+" reportModel"+projectJoin+clause+' ORDER BY e.occurred DESC,e.id';
 return db().prepare(sql).bind(...args);
}
export async function billingRows(q:URLSearchParams,fullSnapshot=true):Promise<Row[]>{
 return (await billingRowsQuery(q,fullSnapshot).all<Row>()).results;
}

type OverviewGroup=BillingEvent & {source?:string;tasks?:number;projects?:number;tasksIncomplete?:number;projectsIncomplete?:number};
// Reuse the daily fee scan for the model rows on a drill-down. Range reports
// do not need the extra source dimension or the per-model payload.
const isDayQuery=(q:URLSearchParams)=>!!q.get('from')&&q.get('from')===q.get('to');

function overviewGroupsQuery(q:URLSearchParams,feeOnly:boolean){
 const {clause,args}=billingFilter(q);
 const feeSource=q.get('project')?projectJoin:' FROM events e ';
 // Each group uses one price. Round CNY only after all USD costs for the day are known.
 // Limit a group's sum to a safe JS integer even for large imported records.
 const bucketBits=16;
 const maxGroupedTokens=Math.floor(Number.MAX_SAFE_INTEGER / 2**bucketBits);
 // Group source variants only on the overview. Price raw model IDs before
 // combining presets for display, using the same snapshot as the heatmap.
 const dimension=feeOnly && !isDayQuery(q)?'':'e.source,';
 const dayGroup=clause?'e.day':'+e.day';
 const fees=`SELECT e.day,${dimension}e.model,e.cached_known,sum(e.input) input,sum(e.cached) cached,
  sum(e.output) output,sum(e.total) total
  ${feeSource}${clause} GROUP BY ${dayGroup},${dimension}e.model,e.cached_known,e.cached>0,
  e.rowid >> ${bucketBits}, CASE WHEN e.total>${maxGroupedTokens} THEN e.rowid END`;
 if(feeOnly)return {query:db().prepare(fees).bind(...args)};
 const project="coalesce(nullif(p.id,''),p.name,e.project,'')";
 // Deduplicate (thread, project) pairs before joining thread_projects/projects when
 // not filtering by project, avoiding redundant PK lookups on every event row.
 const counts=q.get('project')
  ? `SELECT count(DISTINCT nullif(e.thread,'')) tasks,
   count(DISTINCT nullif(${project},'')) projects,
   max(e.total>0 AND coalesce(e.thread,'')='') tasksIncomplete,
   max(e.total>0 AND ${project}='') projectsIncomplete
   ${projectJoin}${clause}`
  : `SELECT count(DISTINCT nullif(e.thread,'')) tasks,
   count(DISTINCT nullif(${project},'')) projects,
   max(e.pos AND coalesce(e.thread,'')='') tasksIncomplete,
   max(e.pos AND ${project}='') projectsIncomplete
   FROM (SELECT e.thread,e.project,max(e.total>0) pos FROM events e${clause} GROUP BY +e.thread,e.project) e
   LEFT JOIN thread_projects t ON t.thread=e.thread LEFT JOIN projects p ON p.id=t.project_id`;
 // Use one SQLite snapshot even when a device syncs while the report is opening.
 const sql=`SELECT fees.*,counts.* FROM (${fees}) fees CROSS JOIN (${counts}) counts`;
 return {
  query:db().prepare(sql).bind(...args,...args),
  split:()=>[db().prepare(fees).bind(...args),db().prepare(counts).bind(...args)] as const
 };
}

export type OverviewDay={
 day:string;tokens:number;
 models:{name:string;tokens:number;unpricedTokens:number;usdPico:string;cnyPico:string|null}[];
};
export type OverviewPayload={
 days:OverviewDay[];
 tokens:number;
 activeDays:number;
 tasks:number;
 projects:number;
 tasksIncomplete:boolean;
 projectsIncomplete:boolean;
 hasRecords:boolean;
 fee:BillingTotal;
 liveFx?:import('./live-fx').LiveFx;
};

async function overviewSnapshot(q:URLSearchParams,feeOnly:boolean,preferCachedFx:boolean){
 const {query,split}=overviewGroupsQuery(q,feeOnly);
 if(preferCachedFx)return billingContextForSsr<[OverviewGroup]>([query]);
 try{
  return await billingSnapshot<[OverviewGroup]>([query]);
 }catch(error){
  // Recover once in one read-only snapshot, independent of live FX and the cross join.
  if(!split)throw error;
  const [fees,counts]=split();
  type Counts=Pick<OverviewGroup,'tasks'|'projects'|'tasksIncomplete'|'projectsIncomplete'>;
  const {config,fxStale,rows:[groups,totals]}=await billingContextForSsr<[OverviewGroup,Counts]>([fees,counts]);
  if(groups.length)Object.assign(groups[0],totals[0]);
  console.warn('Overview recovered with cached FX and separate counts');
  return {config,fxStale,rows:[groups] as [OverviewGroup[]]};
 }
}

export async function overviewReport(q:URLSearchParams,options?:{feeOnly?:boolean;preferCachedFx?:boolean}):Promise<{payload:{fee:BillingTotal & {daily:(BillingTotal & {day:string})[]}}|OverviewPayload;fxStale:boolean}>{
 const feeOnly=options?.feeOnly===true;
 const singleDay=feeOnly && isDayQuery(q);
 const {config,fxStale,rows:[rows]}=await overviewSnapshot(q,feeOnly,!!options?.preferCachedFx);
 const fees=new Map<string,MutableTotal>();
 const dailyTokens=new Map<string,number>();
 const dailyModels=new Map<string,Map<string,{tokens:number;unpricedTokens:number;usd:bigint}>>();
 let tokens=0;
 for(const row of rows){
  let dayAcc=fees.get(row.day);if(!dayAcc){dayAcc=emptyMutable();fees.set(row.day,dayAcc);}
  const cost=priceEvent(row,config);
  addMutable(dayAcc,cost);
  if(feeOnly&&!singleDay)continue;
  let models=dailyModels.get(row.day);
  if(!models){models=new Map();dailyModels.set(row.day,models);}
  const name=reportModelName(row.source??'',row.model)||'未分模型';
  const model=models.get(name)??{tokens:0,unpricedTokens:0,usd:BigInt(0)};
  model.tokens+=row.total;
  model.unpricedTokens+=cost.unpricedTokens;
  model.usd+=BigInt(cost.usdPico);
  models.set(name,model);
  tokens+=row.total;
  dailyTokens.set(row.day,(dailyTokens.get(row.day)||0)+row.total);
 }
 const totalFee=emptyMutable();
 const breakdown=[];
 for(const [day,daily] of fees){
  const cny=BigInt(currentCny(String(daily.usd),config.liveFx!));
  if(feeOnly)breakdown.push({day,...toBillingTotal(daily),cnyPico:String(cny)});
  totalFee.usd+=daily.usd;
  totalFee.cny+=cny;
  totalFee.pricedTokens+=daily.pricedTokens;
  totalFee.unpricedTokens+=daily.unpricedTokens;
  totalFee.cnyTokens+=daily.cnyTokens;
 }
 const fee=toBillingTotal(totalFee);
 if(feeOnly){
  breakdown.sort((a,b)=>a.day.localeCompare(b.day));
  const modelFees=singleDay ? Array.from(dailyModels.get(q.get('from')!)??[],([name,{tokens,unpricedTokens,usd}])=>({
   name,tokens,unpricedTokens,usdPico:String(usd),
   cnyPico:tokens>unpricedTokens && config.liveFx?.rate ? currentCny(String(usd),config.liveFx) : null,
  })) : undefined;
  return {payload:{fee:{...fee,daily:breakdown,...(modelFees ? {modelFees} : {})}},fxStale};
 }
 const days=[...dailyTokens].sort(([a],[b])=>a.localeCompare(b)).map(([day,dayTokens])=>({
  day,tokens:dayTokens,
  models:Array.from(dailyModels.get(day)!,([name,{tokens,unpricedTokens,usd}])=>({
   name,tokens,unpricedTokens,usdPico:String(usd),
   cnyPico:tokens>unpricedTokens && config.liveFx?.rate ? currentCny(String(usd),config.liveFx) : null,
  })).filter(model=>model.tokens>0).sort((a,b)=>b.tokens-a.tokens||a.name.localeCompare(b.name)),
 }));
 let activeDays=0;for(const dayTokens of dailyTokens.values())if(dayTokens>0)activeDays++;
 return {
  payload:{
   days,tokens,activeDays,
   tasks:rows[0]?.tasks??0,projects:rows[0]?.projects??0,
   tasksIncomplete:!!rows[0]?.tasksIncomplete,projectsIncomplete:!!rows[0]?.projectsIncomplete,
   hasRecords:rows.length>0,fee,liveFx:config.liveFx
  },
  fxStale
 };
}

export function summarize(rows:Row[],config:BillingConfig){return rows.reduce((a,e)=>addTotal(a,priceEvent(e,config)),emptyTotal());}

const pageSize=30;
const bucketBits=16;
const maxGroupedTokens=Math.floor(Number.MAX_SAFE_INTEGER / 2**bucketBits);
const projectId="coalesce(p.id,'')";
const projectName="coalesce(p.name,e.project)";
const taskKey="CASE WHEN e.thread='' THEN e.id ELSE e.thread END";
const sumTokens='sum(e.input) input,sum(e.cached) cached,sum(e.output) output,sum(e.total) total';
const safeBuckets=`e.rowid >> ${bucketBits}, CASE WHEN max(e.input,e.cached,e.output,e.total)>${maxGroupedTokens} THEN e.rowid END`;
const priceGroups='e.day,e.source,e.model,e.cached_known,e.cached>0';
const fxScale=BigInt(1_000_000);

type ChargeBucket=BillingEvent & {source:string;roundingLoss:number};
type ProjectBucket=ChargeBucket & {projectId:string;project:string;latest:string};
type TaskBucket=ChargeBucket & {taskKey:string;id:string;title:string;project:string;taskSource:string;taskDay:string;taskCount:number};
type TaskTotal={acc:MutableTotal;id:string;title:string;project:string;source:string;day:string;model:string};

// Generate the per-price remainders inside the same read as the report.
// Only fractional millionths contribute to (price * FX) mod 1,000,000.
// Slice validated decimal strings directly so no amount ever passes through REAL.
function fractionalMicros(column:string){
 return `CASE WHEN instr(${column},'.')>0
  THEN CAST(substr(substr(${column},instr(${column},'.')+1)||'000000',1,6) AS INTEGER) ELSE 0 END`;
}
function roundingSql(asOfDay:string,rate:string|null|undefined){
 // undefined selects the durable SSR rate. null is a known missing live rate.
 if(rate!==undefined&&(!rate||decimalMicro(rate)%fxScale===BigInt(0))){
  return {cte:'',join:'',sum:'0',args:[] as string[]};
 }
 const fxSql=rate===undefined
  ?"SELECT json_extract(value,'$.rate') rate FROM settings WHERE key='billing_live_fx' AND json_valid(value)"
  :'SELECT ? rate';
 // The initial read-only database has the same defaults as resolveConfig.
 const defaults=initialPrices(asOfDay).map(p=>[p.model,p.effective,p.input,p.cached,p.output]);
 return {
  cte:`fx_rate AS MATERIALIZED (SELECT ${fractionalMicros('rate')} micros FROM (${fxSql})),
   prices AS (
    SELECT model,effective,input,cached,output FROM billing_prices
     WHERE revision=(SELECT max(revision) FROM billing_revisions)
    UNION ALL
    SELECT value->>0,value->>1,value->>2,value->>3,value->>4
     FROM json_each(?) WHERE NOT EXISTS(SELECT 1 FROM billing_revisions)
   ),
   spans AS MATERIALIZED (
    SELECT model,effective,lead(effective,1,'9999-99-99') OVER (PARTITION BY model ORDER BY effective) until_day,
     min(effective) OVER (PARTITION BY model) first_day,
     max(CASE WHEN effective<=? THEN effective END) OVER (PARTITION BY model) current_day,
     (${fractionalMicros('input')}*micros)%1000000 input,
     CASE WHEN cached<>'' THEN (${fractionalMicros('cached')}*micros)%1000000 END cached,
     (${fractionalMicros('output')}*micros)%1000000 output
    FROM prices CROSS JOIN fx_rate WHERE micros<>0
   ),
   fx_coeff AS MATERIALIZED (
    SELECT model,effective from_day,until_day to_day,input,cached,output FROM spans WHERE input OR cached OR output
    UNION ALL
    SELECT model,'0000-00-00',first_day,input,cached,output FROM spans
     WHERE effective=current_day AND (input OR cached OR output)
   )`,
  join:' LEFT JOIN fx_coeff f ON f.model=e.model AND e.day>=f.from_day AND e.day<f.to_day ',
  sum:`sum(CASE WHEN f.model IS NOT NULL AND e.cached_known<>0 AND (e.cached=0 OR f.cached IS NOT NULL)
   THEN (((e.input-e.cached)%1000000)*f.input + (e.cached%1000000)*coalesce(f.cached,0)
    + (e.output%1000000)*f.output)%1000000 ELSE 0 END)`,
  args:[...(rate?[rate]:[]),JSON.stringify(defaults),asOfDay],
 };
}

type BillingScope=ReturnType<typeof billingFilter>;
type RoundingSql=ReturnType<typeof roundingSql>;
function billingGroupsQuery({clause,args}:BillingScope,rounding:RoundingSql){
 const withFx=rounding.cte?'WITH '+rounding.cte:'';
 const dayGroup=clause?'e.day':'+e.day';
 const sql=`${withFx} SELECT e.day,e.source,e.model,e.cached_known,${projectId} projectId,${projectName} project,
  max(e.occurred) latest,${sumTokens},${rounding.sum} roundingLoss
  ${projectJoin}${rounding.join}${clause}
  GROUP BY ${dayGroup},e.source,e.model,e.cached_known,e.cached>0,${projectId},${projectName},${safeBuckets}`;
 return db().prepare(sql).bind(...rounding.args,...args);
}

function billingTaskQuery(q:URLSearchParams,{clause,args}:BillingScope,offset:number,rounding:RoundingSql){
 const eventScope=q.get('project')?projectJoin:' FROM events e ';
 const selectedEvents=' FROM page CROSS JOIN events e ON '+taskKey+'=page.taskKey ';
 const pageJoin=projectJoin.replace(' FROM events e ',selectedEvents);
 const pageCostJoin=q.get('project')?pageJoin:selectedEvents;
 const sql=`WITH ${rounding.cte?rounding.cte+',':''}
  task_keys AS MATERIALIZED (
   SELECT ${taskKey} taskKey,max(e.occurred) latest,min(e.id) firstId
   ${eventScope}${clause} GROUP BY ${taskKey}
  ),
  page AS MATERIALIZED (
   SELECT taskKey,latest,firstId FROM task_keys ORDER BY latest DESC,firstId LIMIT ${pageSize} OFFSET ?
  ),
  page_cost AS (
   SELECT page.taskKey,e.day,e.source,e.model,e.cached_known,${sumTokens},${rounding.sum} roundingLoss
   ${pageCostJoin}${rounding.join}${clause}
   GROUP BY page.taskKey,${priceGroups},${safeBuckets}
  )
  SELECT counts.taskCount,page.taskKey,m.id,m.title,coalesce(p.name,m.project) project,m.source taskSource,m.day taskDay,
   c.day,c.source,c.model,c.cached_known,c.input,c.cached,c.output,c.total,c.roundingLoss
  FROM (SELECT count(*) taskCount FROM task_keys) counts
  LEFT JOIN page ON 1
  LEFT JOIN events m ON m.id=(
   SELECT e.id ${eventScope}${clause}${clause?' AND':' WHERE'} ${taskKey}=page.taskKey AND e.occurred=page.latest
   ORDER BY e.id LIMIT 1
  )
  LEFT JOIN thread_projects t ON t.thread=m.thread LEFT JOIN projects p ON p.id=t.project_id
  LEFT JOIN page_cost c ON c.taskKey=page.taskKey
  ORDER BY page.latest DESC,page.firstId`;
 return db().prepare(sql).bind(...rounding.args,...args,offset,...args,...args);
}

function addBucket(acc:MutableTotal,cost:BillingTotal,loss:number){
 acc.usd+=BigInt(cost.usdPico);
 // Retain the remainder until all buckets for this dimension have been added.
 acc.roundingLoss+=BigInt(loss);
 acc.pricedTokens+=cost.pricedTokens;
 acc.unpricedTokens+=cost.unpricedTokens;
 acc.cnyTokens+=cost.cnyTokens;
}
function dimensionTotal(acc:MutableTotal,rate:bigint):BillingTotal{
 return {...toBillingTotal(acc),cnyPico:String((acc.usd*rate-acc.roundingLoss)/fxScale)};
}

function exportBuckets(rows:Row[],offset:number){
 // billingRows is already ordered newest first. Keep references, not a priced
 // copy of every event. Only the visible page needs task-specific metadata.
 const tasks=new Map<string,{latest:Row;firstId:string;rows:Row[]}>();
 for(const e of rows){
  const key=e.thread||e.id;
  const task=tasks.get(key);
  if(task){
   task.rows.push(e);
   if(e.id<task.firstId)task.firstId=e.id;
  }else tasks.set(key,{latest:e,firstId:e.id,rows:[e]});
 }
 const ordered=[...tasks].sort(([,a],[,b])=>
  a.latest.occurred===b.latest.occurred?(a.firstId<b.firstId?-1:1):a.latest.occurred>b.latest.occurred?-1:1);
 const buckets=ordered.slice(offset,offset+pageSize).flatMap(([taskKey,{latest,rows}])=>rows.map(row=>({
  ...row,taskKey,id:latest.id,title:latest.title,project:latest.project,taskSource:latest.source,
  taskDay:latest.day,taskCount:tasks.size,
 })));
 return {groups:rows,taskBuckets:buckets,taskCount:tasks.size};
}

type ReportMetadata=[ModelOption];
type Aggregates=[ProjectBucket,TaskBucket];
async function reportData(q:URLSearchParams,scope:BillingScope,offset:number,ssr:boolean){
 const today=dayKey();
 const metadata:ReadStatements<ReportMetadata>=[modelOptionsQuery(db())];
 // Only exports read individual events.
 if(q.get('export')==='1'){
  type ExportRows=[Row,...ReportMetadata];
  const queries:ReadStatements<ExportRows>=[billingRowsQuery(q),...metadata];
  const {config,rows:[snapshotRows,...info]}=ssr
   ?await billingContextForSsr<ExportRows>(queries,today)
   :await billingSnapshot<ExportRows>(queries,readBillingFx(),today);
  return {config,info,snapshotRows,aggregated:null};
 }
 const liveFx=ssr?undefined:await readBillingFx();
 const rounding=roundingSql(today,liveFx?.rate);
 type ReportRows=[...Aggregates,...ReportMetadata];
 const queries:ReadStatements<ReportRows>=[
  billingGroupsQuery(scope,rounding),billingTaskQuery(q,scope,offset,rounding),...metadata
 ];
 const {config,rows:[groups,tasks,...info]}=liveFx
  ?await billingSnapshot<ReportRows>(queries,liveFx,today)
  :await billingContextForSsr<ReportRows>(queries,today);
 return {config,info,snapshotRows:null,aggregated:{groups,tasks}};
}

async function verifyBillingExport(q:URLSearchParams){
 const [events]=await readBatch<[Row]>([billingRowsQuery(q)]);
 requireSnapshot(q.get('snapshot'),await exportSnapshot(events,q));
}

export async function billingReport(q:URLSearchParams,options?:{preferCachedFx?:boolean}){
 const offset=Number(q.get('offset')||0);
 if(!Number.isSafeInteger(offset)||offset<0)throw Error('分页无效');
 const scope=billingFilter(q);
 const [{config,aggregated,snapshotRows,info:[models]},coverage]=await Promise.all([
  reportData(q,scope,offset,!!options?.preferCachedFx),readServerCoverage()
 ]);
 const modelOptions=reportModelOptions(models);
 const snapshot=snapshotRows?await exportSnapshot(snapshotRows,q):undefined;
 if(snapshot)requireSnapshot(q.get('snapshot'),snapshot);
 const {groups:rows,taskBuckets,taskCount}=aggregated
  ? {groups:aggregated.groups,taskBuckets:aggregated.tasks.filter(row=>row.id!=null),taskCount:aggregated.tasks[0]?.taskCount??0}
  : exportBuckets(snapshotRows!,offset);

 const summaryAcc=emptyMutable();
 const days=new Map<string,MutableTotal>();
 const byModel=new Map<string,{acc:MutableTotal;latest:string}>();
 const projects=new Map<string,{name:string;acc:MutableTotal;latest:string}>();
 let currentPriceTokens=0;
 const unpricedReasons={removedModel:0,beforePriceEffective:0,missingPrice:0,missingUsage:0};
 const rate=config.liveFx?.rate?decimalMicro(config.liveFx.rate):BigInt(0);
 for(const row of rows){
  const match=eventPrice(row,config);
  const cost=priceEvent(row,config,match);
  const latest='latest' in row?row.latest:row.occurred;
  const loss='roundingLoss' in row?row.roundingLoss:Number(BigInt(cost.usdPico)*rate%fxScale);
  if(match.currentPrice)currentPriceTokens+=cost.pricedTokens;
  if(cost.unpricedTokens){
   if(row.cached_known===0)unpricedReasons.missingUsage+=row.total;
   else if(!row.model)unpricedReasons.removedModel+=row.total;
   else unpricedReasons.missingPrice+=row.total;
  }
  addBucket(summaryAcc,cost,0);
  let daily=days.get(row.day);
  if(!daily){daily=emptyMutable();days.set(row.day,daily);}
  addBucket(daily,cost,0);

  const name=reportModelName(row.source,row.model);
  let model=byModel.get(name);
  if(!model){model={acc:emptyMutable(),latest};byModel.set(name,model);}
  if(latest>model.latest)model.latest=latest;
  addBucket(model.acc,cost,loss);

  const projectKey=row.projectId||row.project;
  let project=projects.get(projectKey);
  if(!project){
   project={name:row.project||'未分类',acc:emptyMutable(),latest};
   projects.set(projectKey,project);
  }else if(latest>project.latest){
   project.name=row.project||'未分类';
   project.latest=latest;
  }
  addBucket(project.acc,cost,loss);
 }

 const tasks=new Map<string,TaskTotal>();
 for(const row of taskBuckets){
  const model=reportModelName(row.source,row.model);
  let task=tasks.get(row.taskKey);
  if(!task){
   task={acc:emptyMutable(),id:row.id,title:row.title||'历史用量汇总',project:row.project,source:row.taskSource,day:row.taskDay,model};
   tasks.set(row.taskKey,task);
  }else if(task.model!==model)task.model='多个模型';
  const cost=priceEvent(row,config);
  addBucket(task.acc,cost,'roundingLoss' in row?row.roundingLoss:Number(BigInt(cost.usdPico)*rate%fxScale));
 }

 let totalCny=BigInt(0);
 const trend=[...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,acc])=>{
  const cnyPico=currentCny(String(acc.usd),config.liveFx!);
  totalCny+=BigInt(cnyPico);
  return {day,...toBillingTotal(acc),cnyPico};
 });
 const summary={...toBillingTotal(summaryAcc),cnyPico:String(totalCny)};
 const rank=(a:{acc:MutableTotal;latest:string},b:{acc:MutableTotal;latest:string})=>
  a.acc.usd>b.acc.usd?-1:a.acc.usd<b.acc.usd?1:b.latest.localeCompare(a.latest);
 const rankedModels=[...byModel].map(([name,value])=>({name:name||'模型信息已清除',...value}))
  .sort(rank).map(({name,acc})=>({name,total:dimensionTotal(acc,rate)}));
 const rankedProjects=[...projects.values()].sort(rank).map(({name,acc})=>({name,total:dimensionTotal(acc,rate)}));
 if(snapshot&&q.has('snapshot'))await verifyBillingExport(q);
 return {
  snapshot,summary,currentPriceTokens,
  unpricedReasons,liveFx:config.liveFx,fxNeedsRefresh:!isFxFresh(config.liveFx??null),coverage,revision:config.revision,trend,models:rankedModels,projects:rankedProjects,
  tasks:[...tasks.values()].map(({acc,...task})=>({...task,cost:dimensionTotal(acc,rate)})),
  taskCount,nextOffset:offset+pageSize<taskCount?offset+pageSize:null,...modelOptions,
  first:trend[0]?.day??'',last:trend.at(-1)?.day??'',
 };
}
