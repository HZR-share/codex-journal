import {db,json} from './store';

const columns='id day occurred thread title summary project model input cached output reasoning total source cached_known reasoning_known'.split(' ');
const usage=['input','cached','output','reasoning','total'];
const archive=" 'dual_usage:' ";
const snapshot=columns.map(k=>"'"+k+"',b."+k).join(',');
const extract=columns.map(k=>"json_extract(s.value,'$."+k+"')").join(',');
const match=`FROM json_each(?) j
 JOIN events a ON a.id=json_extract(j.value,'$.keep')
 JOIN events b ON b.id=json_extract(j.value,'$.drop')
 WHERE a.source='codex' AND b.source='codex' AND a.thread=b.thread AND a.thread<>''
 AND a.id<>b.id AND a.total>0 AND a.model=b.model
 AND abs(julianday(a.occurred)-julianday(b.occurred))*86400<=3.0001
 AND a.occurred=json_extract(j.value,'$.at')
 AND b.occurred=json_extract(j.value,'$.otherAt')
 AND ${usage.map(k=>"a."+k+"=b."+k+" AND a."+k+"=json_extract(j.value,'$."+k+"')").join(' AND ')}
 AND NOT EXISTS(SELECT 1 FROM settings WHERE key=${archive}||b.id)`;

// Only the private machine API accepts a bounded list of pairs identified
// from independent log deltas. Never infer duplicates by timestamp alone.
export async function repairUsage(action:unknown,pairs:unknown){
 if(!Array.isArray(pairs)||!pairs.length||pairs.length>200)return json({error:'Invalid pair count'},400);
 const ids=new Set<string>();
 for(const p of pairs){
  for(const id of [p?.keep,p?.drop]){
   if(typeof id!=='string'||!/^u-[a-f0-9]{64}$/.test(id)||ids.has(id))return json({error:'Invalid or overlapping pair'},400);
   ids.add(id);
  }
 }
 const payload=JSON.stringify(pairs),d=db();
 const archived=`FROM json_each(?) j JOIN settings s ON s.key=${archive}||json_extract(j.value,'$.drop')
 WHERE json_extract(s.value,'$.keep')=json_extract(j.value,'$.keep')`;
 const status=d.prepare(`SELECT json_extract(s.value,'$.id') id ${archived}`).bind(payload);
 if(action==='preview'){
  const rows=await d.prepare(`SELECT b.id,b.day,b.total ${match}`).bind(payload).all();
  return json({eligible:rows.results,archived:(await status.all()).results});
 }
 if(action==='archive'){
  // D1 batches are atomic. A stale preview aborts the entire batch.
  const result=await d.batch([
   d.prepare(`INSERT INTO settings(key,value) SELECT ${archive}||b.id,json_object('keep',a.id,${snapshot}) ${match}`).bind(payload),
   d.prepare(`INSERT INTO settings(key,value) SELECT 'dual_usage_mismatch',NULL WHERE (SELECT count(*) ${archived})<>?`).bind(payload,pairs.length),
   d.prepare(`DELETE FROM events WHERE source='codex' AND id IN (SELECT json_extract(s.value,'$.id') ${archived})`).bind(payload),
   status
  ]);
  return json({archived:result[3].results});
 }
 if(action==='restore'){
  const result=await d.batch([
   d.prepare(`INSERT INTO events(${columns.join(',')}) SELECT ${extract} ${archived}`).bind(payload),
   d.prepare(`DELETE FROM settings WHERE key IN (SELECT s.key ${archived})`).bind(payload)
  ]);
  return json({restored:result[0].meta.changes});
 }
 return json({error:'Unknown operation'},400);
}
