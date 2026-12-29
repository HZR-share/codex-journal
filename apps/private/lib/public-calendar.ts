import {readServerCoverage} from './history-policy';
import {deliverPublicPayload} from './public-delivery';
import {db} from './store';
import {calendarBillingSnapshot,publicUsageDays,publicUsageStatement,type PublicUsageRow,type PublicUsage} from './billing';
import {calendarActivity,recentPeriodCounts,type CalendarActivityRow} from './public-recent';
import {addDays,dayKey,TZ} from './journal';

type DayTotal={day:string;tokens:number;tasks:number;projects:number;tasksIncomplete:boolean;projectsIncomplete:boolean;hours:number[];billing?:import('./billing-core').BillingTotal;usage?:PublicUsage;models?:import('./public-model').ModelUsage[]};
type PeriodCount={key:string;tasks:number;projects:number};
type AggregateCount={tasks:number;projects:number;tasksIncomplete:boolean;projectsIncomplete:boolean};
type Coverage={start:string;end:string};
type Snapshot={days:DayTotal[];coverage:Coverage[];periods:PeriodCount[];totals:AggregateCount};
type CalendarState={enabled:string|null;version:number|null;hash:string|null;status:string|null};

function mergedCoverage(rows:Coverage[]):Coverage[]{
 const sorted=rows.filter(r=>r.start&&r.end).sort((a,b)=>a.start.localeCompare(b.start));const result:Coverage[]=[];
 for(const row of sorted){const last=result.at(-1);if(last&&row.start<=last.end){if(row.end>last.end)last.end=row.end;}else result.push({...row});}
 return result;
}
async function snapshot():Promise<Snapshot>{
 // Use the same event snapshot for usage, hours and all distinct counts.
 // The hour totals and the daily tokens must agree even during a sync.
 type HourRow={day:string;hour:string;tokens:number};
 const [coverage,{config,rows:[activity,hours,usageRows]}]=await Promise.all([
  readServerCoverage(),
  calendarBillingSnapshot<[CalendarActivityRow,HourRow,PublicUsageRow]>([
   db().prepare(`SELECT e.day,e.thread,coalesce(t.project_id,e.project,'') project,sum(e.total) tokens
    FROM events e LEFT JOIN thread_projects t ON t.thread=e.thread
    GROUP BY e.day,e.thread,coalesce(t.project_id,e.project,'') ORDER BY e.day`),
   db().prepare("SELECT day,substr(occurred,1,16) hour,sum(total) tokens FROM events GROUP BY day,hour"),
   publicUsageStatement()
  ])
 ]);
 const {days,periods,totals}=calendarActivity(activity);
 const usage=publicUsageDays(config,usageRows);
 const localHour=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hourCycle:'h23',hour:'2-digit'});
 const byDay=new Map<string,number[]>();
 for(const h of hours){
  if(!byDay.has(h.day))byDay.set(h.day,Array(24).fill(0));
  const hour=typeof h.hour==='number'?h.hour:Number(localHour.format(new Date(h.hour+':00Z')));
  byDay.get(h.day)![hour]+=h.tokens;
 }
 return {
  days:days.map(row=>({...row,hours:byDay.get(row.day)||Array(24).fill(0),billing:usage.get(row.day)?.billing,usage:usage.get(row.day)?.usage,models:usage.get(row.day)?.models.sort((a,b)=>b.tokens-a.tokens||a.name.localeCompare(b.name))})),
  coverage:mergedCoverage(coverage),
  periods:[...periods,...recentPeriodCounts(activity,addDays(dayKey(),365))],
  totals
 };
}
async function digest(s:string){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));return Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,'0')).join('');}
async function sendSnapshot(version:number,data:Snapshot){
 const limit=640000,encode=new TextEncoder();
 const {days,...meta}=data;
 if(encode.encode(JSON.stringify(data)).length<=limit){
  await deliverPublicPayload('/api/calendar/publish',{version,...data});
  return;
 }
 const parts:Snapshot['days'][]=[];
 let current:Snapshot['days']=[],size=encode.encode(JSON.stringify(meta)).length;
 for(const day of days){
  const bytes=encode.encode(JSON.stringify(day)).length+1;
  if(current.length&&(current.length>=1000||size+bytes>limit)){
   parts.push(current);current=[];size=0;
  }
  current.push(day);size+=bytes;
 }
 if(current.length)parts.push(current);
 if(parts.length<2)throw Error('单日公开数据超出上限');
 for(const [index,records] of parts.entries()){
  await deliverPublicPayload('/api/calendar/publish',{version,part:{index,count:parts.length},
   ...(index===0?meta:{coverage:[]}),days:records});
 }
}
async function send(version:number,data:Snapshot){
 try{
  await sendSnapshot(version,data);
  await db().prepare('UPDATE calendar_publication SET status=?,error=? WHERE id=1 AND version=?').bind('published','',version).run();
  return 'published' as const;
 }
 catch(e){
  const reason=e instanceof Error?e.message:'连接异常';
  const update=await db().prepare(`UPDATE calendar_publication SET status='retry',error=?
   WHERE id=1 AND version=? AND status<>'published'`).bind(reason.slice(0,120),version).run();
  if(!update.meta.changes){
   const current=await calendarState();
   if(current.version===version&&current.status==='published')return 'published' as const;
  }
  return 'retry' as const;
 }
}

export async function calendarState(){
 const row=await db().prepare(`SELECT (SELECT value FROM settings WHERE key='public_enabled') enabled,
  p.version,p.hash,p.status FROM (SELECT 1) LEFT JOIN calendar_publication p ON p.id=1`).first<CalendarState>();
 if(!row)throw Error('无法读取公开日历状态');
 return row;
}

// Migration 0004 could strip model rows from an already acknowledged snapshot.
// Version the private fingerprint, not the payload, so an enabled site reissues
// the calendar exactly once even without new events. Retries keep that version.
const PUBLICATION_CONTRACT='calendar:v4:';

export async function reconcilePublicCalendar(reportUnchanged=false){
 // Read the publication version BEFORE taking the event snapshot. Otherwise
 // a slow older sync can issue a higher version after a newer sync finishes.
 let old=await calendarState();
 for(let attempt=0;attempt<2;attempt++){
  if(old.enabled==='false')return 'disabled' as const;
  const data=await snapshot(),payload=JSON.stringify(data),hash=await digest(PUBLICATION_CONTRACT+payload);
  if(old.hash===hash&&old.version!==null){
   if(old.status==='published')return reportUnchanged?'unchanged' as const:'published' as const;
   const current=await calendarState();
   if(current.enabled==='false')return 'disabled' as const;
   if(current.version!==old.version){old=current;continue;}
   return current.status==='published'?'published' as const:send(old.version,data);
  }
  const version=(old.version??0)+1;
  const result=await db().prepare(`INSERT INTO calendar_publication(id,version,hash,payload,status,error)
   SELECT 1,?,?,?,'pending','' WHERE NOT EXISTS(
    SELECT 1 FROM settings WHERE key='public_enabled' AND value='false'
   ) ON CONFLICT(id) DO UPDATE SET version=excluded.version,hash=excluded.hash,payload=excluded.payload,
    status=excluded.status,error=excluded.error WHERE calendar_publication.version=?`)
   .bind(version,hash,payload.length>400000?'{}':payload,old.version??0).run();
  // A pause or a newer publication can land while the snapshot is committed.
  old=await calendarState();
  if(result.meta.changes&&old.enabled!=='false'&&old.version===version&&old.status!=='published')return send(version,data);
  if(old.enabled==='false')return 'disabled' as const;
  if(old.status==='published'&&old.hash===hash)return 'published' as const;
 }
 return 'retry' as const;
}
