import {db,cleanUsage} from './store';

type Item={event:ReturnType<typeof cleanUsage>;raw:Record<string,unknown>;hasWorkspace:boolean};
const fields=['input','cached','output','reasoning','total'] as const;
type Hour={hour:string}&Record<typeof fields[number],number>;
const hourOf=(row:Item)=>row.event.occurred.slice(0,13);

// A legacy rollup has no event IDs. Stage only the corresponding UTC hours,
// across requests and devices. The actual event swap is guarded in the D1 batch.
export async function reconcileHours<T extends Item>(incoming:T[],source:string){
 const hours=new Set<string>();
 const pending:D1PreparedStatement[]=[];
 const cleanup:D1PreparedStatement[]=[];
 if(source!=='codex'||!incoming.length)return {events:incoming,hours,pending,cleanup};
 const unique=[...new Set(incoming.map(hourOf))];
 const rows=await db().prepare(`SELECT substr(occurred,1,13) hour,
  sum(input) input,sum(cached) cached,sum(output) output,sum(reasoning) reasoning,sum(total) total
  FROM events WHERE id GLOB 'retained:*' AND substr(occurred,1,13) IN (SELECT value FROM json_each(?))
  GROUP BY 1`).bind(JSON.stringify(unique)).all<Hour>();
 if(!rows.results.length)return {events:incoming,hours,pending,cleanup};
 const matched=new Set(rows.results.map(r=>r.hour));
 const events=incoming.filter(e=>!matched.has(hourOf(e)));
 for(const bucket of rows.results){
  const prefix='history_stage:'+bucket.hour+':';
  const staged=await db().prepare('SELECT value FROM settings WHERE key>=? AND key<?')
   .bind(prefix,prefix.slice(0,-1)+';').all<{value:string}>();
  const parts=new Map<string,T>();
  for(const {value} of staged.results){
   const row=JSON.parse(value) as T;
   parts.set(row.event.id,row);
  }
  const added=incoming.filter(row=>hourOf(row)===bucket.hour);
  for(const row of added)parts.set(row.event.id,row);
  const list=[...parts.values()];
  const sums=fields.map(k=>list.reduce((n,r)=>n+(r.event[k]??0),0));
  if(fields.some((k,i)=>sums[i]>bucket[k]))throw Error('历史小时用量超出汇总，请核对原始日志');
  if(sums[4]!==bucket.total){
   for(const {event,raw} of added){
    const metadata={sourceKey:raw.sourceKey,sourceName:raw.sourceName,sourceAlias:raw.sourceAlias};
    pending.push(db().prepare(`INSERT INTO settings(key,value) VALUES(?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value`)
     .bind(prefix+event.id,JSON.stringify({event,raw:metadata,hasWorkspace:false})));
   }
   continue;
  }
  if(fields.some((k,i)=>sums[i]!==bucket[k]))throw Error('历史小时用量构成不一致');
  events.push(...list);
  hours.add(bucket.hour);
  cleanup.push(db().prepare('DELETE FROM settings WHERE key>=? AND key<?').bind(prefix,prefix.slice(0,-1)+';'));
 }
 return {events,hours,pending,cleanup};
}
