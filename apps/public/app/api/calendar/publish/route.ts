import {parsePart,stagePage} from '../../../../lib/calendar-pages';
import {validModels,isRecord} from '../../../../lib/calendar-schema';
import {env} from 'cloudflare:workers';
import {count,validDay,validHours,validBilling,validUsage,validPeriod,validTotals} from '../../../../lib/calendar-schema';
const NO_STORE={'Cache-Control':'no-store'};
async function authorized(req:Request){const raw=(env as unknown as Record<string,unknown>).PUBLIC_WRITE_KEY;const key=typeof raw==='string'?raw.trim():'';if(!key)return false;const match=(req.headers.get('Authorization')||'').match(/^Bearer\s+(.+)$/i);const provided=match?.[1]?.trim();if(!provided)return false;const a=new TextEncoder().encode(provided),b=new TextEncoder().encode(key);const [x,y]=await Promise.all([crypto.subtle.digest('SHA-256',a),crypto.subtle.digest('SHA-256',b)]);let diff=0;const u=new Uint8Array(x),v=new Uint8Array(y);for(let i=0;i<u.length;i++)diff|=u[i]^v[i];return diff===0;}
export async function POST(req:Request){if(!await authorized(req))return Response.json({error:'Unauthorized'},{status:401,headers:NO_STORE});
 if(req.headers.get('origin')||!req.headers.get('content-type')?.includes('application/json'))return new Response(null,{status:403,headers:NO_STORE});
 let version:number,payload:string,part:ReturnType<typeof parsePart>;
 try{
  const text=await req.text();if(text.length>2000000)throw Error();const b:unknown=JSON.parse(text);
  if(!isRecord(b)||Object.keys(b).some(k=>!['part','version','days','coverage','periods','totals'].includes(k))||!Number.isSafeInteger(b.version)||(b.version as number)<1||!Array.isArray(b.days)||b.days.length>20000||!Array.isArray(b.coverage)||b.coverage.length>200)throw Error();
  let previous='';for(const row of b.days){if(!isRecord(row)||Object.keys(row).some(k=>!['day','tokens','tasks','projects','tasksIncomplete','projectsIncomplete','hours','billing','usage','models'].includes(k))||!validDay(row.day)||row.day<=previous||!count(row.tokens)||(row.tasks!==undefined&&!count(row.tasks))||(row.projects!==undefined&&!count(row.projects))||(row.tasksIncomplete!==undefined&&typeof row.tasksIncomplete!=='boolean')||(row.projectsIncomplete!==undefined&&typeof row.projectsIncomplete!=='boolean')||(row.hours!==undefined&&!validHours(row.hours,row.tokens)))throw Error();if(row.billing!==undefined&&!validBilling(row.billing,row.tokens))throw Error();if(row.usage!==undefined&&!validUsage(row.usage,row.tokens,row.billing))throw Error();if(row.models!==undefined&&!validModels(row.models,row.tokens,row.billing))throw Error();previous=row.day;}
  for(const row of b.coverage){if(!isRecord(row)||Object.keys(row).sort().join(',')!=='end,start'||!validDay(row.start)||!validDay(row.end)||row.end<row.start)throw Error();}
  if(b.periods!==undefined){if(!Array.isArray(b.periods)||b.periods.length>50000)throw Error();const seenPeriods=new Set<string>();for(const p of b.periods){if(!isRecord(p)||Object.keys(p).sort().join(',')!=='key,projects,tasks'||!validPeriod(p.key)||seenPeriods.has(p.key)||!count(p.tasks)||!count(p.projects))throw Error();seenPeriods.add(p.key);}}
  if(b.totals!==undefined&&!validTotals(b.totals))throw Error();
  version=b.version as number;part=parsePart(b.part);
  payload=JSON.stringify({days:b.days,coverage:b.coverage,...(b.periods!==undefined?{periods:b.periods}:{}),...(b.totals!==undefined?{totals:b.totals}:{})});
 }catch{return Response.json({error:'Invalid calendar'},{status:400,headers:NO_STORE});}
 try{
  if(part){
   if(!await stagePage(env.DB!,version,payload,part))return Response.json({error:'Incomplete or stale calendar'},{status:409,headers:NO_STORE});
   if(part.index<part.count-1)return Response.json({ok:true},{headers:NO_STORE});
   payload=JSON.stringify({pages:part.count});
  }
  const r=await env.DB!.prepare('INSERT INTO public_calendar(id,version,payload) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,payload=excluded.payload WHERE excluded.version>public_calendar.version').bind(version,payload).run();
  if(!r.meta.changes){const old=await env.DB!.prepare('SELECT version,payload FROM public_calendar WHERE id=1').first<{version:number;payload:string}>();if(old?.version!==version||old?.payload!==payload)return Response.json({error:'Stale version'},{status:409,headers:NO_STORE});}
  if(r.meta.changes)await env.DB!.prepare('DELETE FROM public_calendar WHERE id<>1 AND version<?').bind(version).run();
  return Response.json({ok:true},{headers:NO_STORE});
 }catch{return Response.json({error:'Storage unavailable'},{status:500,headers:NO_STORE});}
}
