import {useCny} from './presentation.ts';
import {assemblePages} from './calendar-pages';
import {currentCny,type LiveFx} from './live-fx';

import {count,isRecord,validDay,validModels,validHours,validPeriod,validBilling,validUsage,validTotals,
 type PublicBilling,type PublicUsage} from './calendar-schema';

type PublicDay={day:string;tokens:number;tasks?:number;projects?:number;tasksIncomplete?:boolean;
 projectsIncomplete?:boolean;hours?:number[];billing?:PublicBilling;usage?:PublicUsage;models?:import("./public-model").ModelUsage[]};
const pick=(value:unknown,keys:string[])=>isRecord(value)
 ? Object.fromEntries(keys.filter(k=>value[k]!==undefined).map(k=>[k,value[k]])) : undefined;

// Legacy snapshots can predate the current input contract. Project only
// verified numeric values, even when an obsolete field has an allowed name.
export function publicCalendar(raw:unknown){
 const value=isRecord(raw)?raw:{};
 const days:PublicDay[]=[];
 for(const d of Array.isArray(value.days)?value.days:[]){
  if(!isRecord(d)||!validDay(d.day)||!count(d.tokens))continue;
  const day:PublicDay={day:d.day,tokens:d.tokens};
  if(count(d.tasks))day.tasks=d.tasks;
  if(count(d.projects))day.projects=d.projects;
  if(typeof d.tasksIncomplete==='boolean')day.tasksIncomplete=d.tasksIncomplete;
  if(typeof d.projectsIncomplete==='boolean')day.projectsIncomplete=d.projectsIncomplete;
  if(validHours(d.hours,d.tokens))day.hours=d.hours;
  const billing=pick(d.billing,['usdPico','cnyPico','pricedTokens','unpricedTokens','cnyTokens']);
  // Earlier aggregates omitted secondary counts. Only derive what's known
  // from the total. An absent usage breakdown means unknown, never zero.
  if(billing&&count(billing.pricedTokens)){
   billing.unpricedTokens??=d.tokens-billing.pricedTokens;
   billing.cnyTokens??=billing.cnyPico==='0'?0:billing.pricedTokens;
   if(validBilling(billing,d.tokens))day.billing=billing;
  }
  const usage=pick(d.usage,['input','output','cached','reasoning']);
  if(usage){
   usage.cached??=null;
   usage.reasoning??=null;
  }
  if(validUsage(usage,d.tokens,day.billing))day.usage=usage;
  if(validModels(d.models,d.tokens,day.billing))day.models=d.models;
  days.push(day);
 }
 const coverage=[];
 for(const row of Array.isArray(value.coverage)?value.coverage:[]){
  if(isRecord(row)&&validDay(row.start)&&validDay(row.end)&&row.start<=row.end)coverage.push({start:row.start,end:row.end});
 }
 const periods:{key:string;tasks:number;projects:number}[]=[];
 if(Array.isArray(value.periods))for(const row of value.periods){
  if(isRecord(row)&&validPeriod(row.key)&&count(row.tasks)&&count(row.projects))periods.push({key:row.key,tasks:row.tasks,projects:row.projects});
 }
 const totals=pick(value.totals,['tasks','projects','tasksIncomplete','projectsIncomplete']);
 return {days,coverage,...(Array.isArray(value.periods)?{periods}:{}),...(validTotals(totals)?{totals}:{})};
}

type CalendarSnapshot=ReturnType<typeof publicCalendar>;
let snapshot:{payload:string|undefined;calendar:CalendarSnapshot}|undefined;

// SSR and the API share a single sanitized snapshot per isolate. Always check
// the actual payload, including the transition back to an empty database.
export function calendarSnapshot(payload?:string){
    if(snapshot && snapshot.payload===payload)return snapshot.calendar;
    const calendar=publicCalendar(payload===undefined?null:JSON.parse(payload));
    snapshot={payload,calendar};
    return calendar;
}

// Only a strictly newer publication can change a version's payload. Read its
// version on every visit, but do not transfer the full year again on a hit.
// Hold onto the exact snapshot checked by this request across the await.
let verified: { database: D1Database; version: number; base: CalendarSnapshot } | undefined;
export async function readCalendarSnapshot(database: D1Database,from?:string,to?:string) {
    const hit = !from&&!to&&verified?.database === database ? verified : undefined;
    const statement = hit
        ? database.prepare('SELECT version,CASE WHEN version=? THEN NULL ELSE payload END payload FROM public_calendar WHERE id=1').bind(hit.version)
        : database.prepare('SELECT version,payload FROM public_calendar WHERE id=1');
    const row = await statement.first<{version:number;payload:string|null}>();
    if (hit && row?.version === hit.version && row.payload === null) return hit;
    const count=row?.payload?.startsWith('{"pages":')?JSON.parse(row.payload).pages:0;
    const base=count&&row?publicCalendar(await assemblePages(database,row.version,count,from,to)):calendarSnapshot(row?.payload ?? undefined);
    if(from||to)return {database,version:row?.version??0,base:publicCalendar({coverage:base.coverage,days:base.days.filter(d=>(!from||d.day>=from)&&(!to||d.day<=to))})};
    const snapshot = { database, version: row?.version ?? 0, base };
    if (!row) {
        if (verified === hit) verified = undefined;
    } else if (!verified || verified.database !== database || snapshot.version >= verified.version) {
        verified = snapshot;
    }
    return snapshot;
}

export function dashboardETag(version: number, rate: LiveFx['rate']) {
    return `W/"cal:v3:dashboard:${version}:${rate ?? 'none'}:"`;
}

function projectDashboard(base:CalendarSnapshot,liveFx:LiveFx){
    const days=base.days.map(d=>({
        day:String(d.day),
        tokens:Number(d.tokens),
        usage:d.usage,
        models:d.models?.map(({name,tokens,unpricedTokens,usdPico})=>({name,tokens,unpricedTokens,...(useCny?{}:{usdPico}),cnyPico:(tokens===0||tokens>unpricedTokens)&&liveFx.rate?currentCny(usdPico,liveFx):null})),
        billing:d.billing?{...d.billing,cnyPico:currentCny(d.billing.usdPico,liveFx),cnyTokens:liveFx.rate?d.billing.pricedTokens:0}:undefined,
        ...(base.totals?{}:{tasksIncomplete:Boolean(d.tasksIncomplete),projectsIncomplete:Boolean(d.projectsIncomplete)}),
    }));
    const coverage=base.coverage.map(c=>({start:String(c.start),end:String(c.end)}));
    const totals=base.totals?{
        tasks:Number(base.totals.tasks),
        projects:Number(base.totals.projects),
        tasksIncomplete:Boolean(base.totals.tasksIncomplete),
        projectsIncomplete:Boolean(base.totals.projectsIncomplete),
    }:undefined;
    return {days,coverage,totals,coverageApproximate:true};
}

// Only the rate affects the dashboard. FX freshness stays request-specific.
const dashboards=new WeakMap<CalendarSnapshot,{rate:LiveFx['rate'];value:ReturnType<typeof projectDashboard>}>();
export function dashboardCalendar(base:CalendarSnapshot,liveFx:LiveFx){
    const hit=dashboards.get(base);
    if(hit && hit.rate===liveFx.rate)return hit.value;
    const value=projectDashboard(base,liveFx);
    dashboards.set(base,{rate:liveFx.rate,value});
    return value;
}
