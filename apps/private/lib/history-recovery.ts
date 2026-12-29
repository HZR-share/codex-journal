import {db} from './store';
import {dayKey} from './journal';
const fields=['input','cached','output','reasoning','total'] as const;
type Counts=Record<typeof fields[number],number>;
type Entry=Counts&{id:string;occurred:string;model:string};
type Bucket=Counts&{id:string;day:string;occurred:string;thread:string;title:string;summary:string;project:string;model:string};
async function hash(value:unknown){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));return Array.from(new Uint8Array(b)).map(n=>n.toString(16).padStart(2,'0')).join('');}
const zero=():Counts=>({input:0,cached:0,output:0,reasoning:0,total:0});
function add(a:Counts,b:Counts){for(const f of fields){a[f]+=b[f];if(!Number.isSafeInteger(a[f]))throw Error('Token 总量过大');}}
function validCounts(e:Counts){if(fields.some(f=>!Number.isSafeInteger(e[f])||e[f]<0)||e.total!==e.input+e.output||e.cached>e.input||e.reasoning>e.output)throw Error('Token 构成无效');}
function clean(raw:unknown):Entry[]{
 if(!Array.isArray(raw)||!raw.length||raw.length>300)throw Error('每次回填需要 1—300 条记录');
 const ids=new Set<string>();return raw.map(e=>{
  if(!e||typeof e!=='object'||Object.keys(e).some(k=>!['id','occurred','model',...fields].includes(k)))throw Error('回填仅允许匿名模型用量字段');
  if(typeof e.id!=='string'||! /^[a-f0-9]{64}$/.test(e.id)||ids.has(e.id))throw Error('回填记录标识无效或重复');ids.add(e.id);
  if(typeof e.model!=='string'||! /^[a-z0-9][a-z0-9._:-]{0,99}$/i.test(e.model)||e.model==='unknown')throw Error('回填模型无效');
  const date=new Date(e.occurred);if(typeof e.occurred!=='string'||!Number.isFinite(date.getTime()))throw Error('只能回填历史日期');
  validCounts(e);if(!e.total)throw Error('回填 Token 必须大于零');
  return {id:e.id,occurred:date.toISOString(),model:e.model,...Object.fromEntries(fields.map(f=>[f,e[f]]))} as Entry;
 }).sort((a,b)=>a.id.localeCompare(b.id));
}
export async function historicalTotals(){return (await db().prepare("SELECT day,sum(input) input,sum(cached) cached,sum(output) output,sum(reasoning) reasoning,sum(total) total FROM events WHERE id GLOB 'retained:*' GROUP BY day ORDER BY day").all()).results;}
export async function prepareRecovery(raw:unknown){
 const entries=clean(raw),batch=await hash(entries),ledgerKey='history_recovery:'+batch;
 const [old,used]=await Promise.all([
  db().prepare('SELECT value FROM settings WHERE key=?').bind(ledgerKey).first<{value:string}>(),
  db().prepare("SELECT count(*) n FROM settings WHERE key IN (SELECT 'history_recovery_entry:'||value FROM json_each(?))").bind(JSON.stringify(entries.map(e=>e.id))).first<{n:number}>()
 ]);
 if(old)return {already:true as const,batch,audit:JSON.parse(old.value)};
 if(used?.n)throw Error('已有记录完成回填，不能重复导入');
 const groups=new Map<string,{day:string;hour:string;total:Counts;models:Map<string,{occurred:string;total:Counts}>}>();
 for(const e of entries){const day=dayKey(new Date(e.occurred)),hour=e.occurred.slice(0,13),key=day+'|'+hour;let g=groups.get(key);if(!g){g={day,hour,total:zero(),models:new Map()};groups.set(key,g);}add(g.total,e);let m=g.models.get(e.model);if(!m){m={occurred:e.occurred,total:zero()};g.models.set(e.model,m);}if(e.occurred<m.occurred)m.occurred=e.occurred;add(m.total,e);}
 const sortedGroups=[...groups.values()].sort((a,b)=>a.hour.localeCompare(b.hour));
 const matchedRows=(await db().prepare(`SELECT e.* FROM json_each(?) j
  CROSS JOIN events e ON e.id GLOB 'retained:*' AND e.model='' AND e.day=json_extract(j.value,'$[0]') AND substr(e.occurred,1,13)=json_extract(j.value,'$[1]')
   AND e.thread='' AND e.title='' AND e.summary='' AND e.project=''`)
  .bind(JSON.stringify(sortedGroups.map(g=>[g.day,g.hour]))).all<Bucket>()).results;
 const byBucket=new Map<string,Bucket[]>();
 for(const row of matchedRows){
  const key=row.day+'|'+row.occurred.slice(0,13);
  const list=byBucket.get(key);if(list)list.push(row);else byBucket.set(key,[row]);
 }
 const buckets: {before:Bucket;remaining:Counts;models:{model:string;occurred:string;counts:Counts;id:string}[]}[]=[];
 for(const g of sortedGroups){
  const rows=byBucket.get(g.day+'|'+g.hour)||[];
  if(rows.length!==1)throw Error('历史小时汇总缺失或存在歧义，停止回填');const before=rows[0];validCounts(before);
  const remaining=Object.fromEntries(fields.map(f=>[f,before[f]-g.total[f]])) as Counts;validCounts(remaining);
  const models=[];for(const [model,m] of [...g.models].sort(([a],[b])=>a.localeCompare(b)))models.push({model,occurred:m.occurred,counts:m.total,id:'retained:recovery:'+await hash([batch,g.day,g.hour,model])});
  buckets.push({before,remaining,models});
 }
 const fingerprint=await hash({batch,buckets});
 return {already:false as const,batch,ledgerKey,entries,buckets,fingerprint,recoveredTokens:entries.reduce((s,e)=>s+e.total,0)};
}
export async function applyRecovery(raw:unknown,fingerprint:unknown){
 const p=await prepareRecovery(raw);if(p.already)return {already:true,audit:p.audit};
 if(p.fingerprint!==fingerprint)throw Error('历史记录已变化，请重新预览');
 const before=await historicalTotals(),audit={version:1,at:new Date().toISOString(),method:'local-log partial attribution within existing UTC-hour totals',batch:p.batch,recoveredTokens:p.recoveredTokens,entryHashes:p.entries.map(e=>e.id),buckets:p.buckets};
 const statements=[
  db().prepare('INSERT INTO settings(key,value) VALUES(?,?)').bind(p.ledgerKey,JSON.stringify(audit)),
  db().prepare("INSERT INTO settings(key,value) SELECT 'history_recovery_entry:'||value,? FROM json_each(?)").bind(p.batch,JSON.stringify(p.entries.map(e=>e.id)))
 ];
 // A failed conditional guard violates settings.value NOT NULL and rolls back the entire D1 batch.
 for(const b of p.buckets){
  statements.push(db().prepare("INSERT INTO settings(key,value) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM events WHERE id=? AND model='' AND thread='' AND title='' AND summary='' AND project='' AND input=? AND cached=? AND output=? AND reasoning=? AND total=?) THEN ? ELSE NULL END)").bind('history_recovery_guard:'+p.batch+':'+b.before.id,b.before.id,...fields.map(f=>b.before[f]),p.batch));
  statements.push(db().prepare('UPDATE events SET input=?,cached=?,output=?,reasoning=?,total=? WHERE id=?').bind(...fields.map(f=>b.remaining[f]),b.before.id));
  for(const m of b.models)statements.push(db().prepare("INSERT INTO events(id,day,occurred,thread,title,summary,project,model,input,cached,output,reasoning,total) VALUES(?,?,?,'','','','',?,?,?,?,?,?)").bind(m.id,b.before.day,m.occurred,m.model,...fields.map(f=>m.counts[f])));
 }
 try{await db().batch(statements);}catch{const existing=await prepareRecovery(raw);if(existing.already)return {already:true,audit:existing.audit};throw Error('历史记录已变化，回填已回滚，请重新预览');}
 const after=await historicalTotals();if(JSON.stringify(before)!==JSON.stringify(after))throw Error('历史 Token 总量校验失败');
 return {already:false,audit,totalsUnchanged:true};
}
