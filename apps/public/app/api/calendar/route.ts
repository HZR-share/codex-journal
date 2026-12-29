import {validDay} from '../../../lib/calendar-schema';
import {matchesPublicETag} from '../../../lib/public-etag';
import {readCalendarSnapshot,dashboardCalendar,dashboardETag} from '../../../lib/public-calendar';
import {env} from 'cloudflare:workers';
import {readCalendarFx} from '../../../lib/calendar-fx';

export async function GET(request?:Request){
 try{
  const query=request&&new URL(request.url).searchParams;
  const from=query?.get('from')||undefined,to=query?.get('to')||undefined;
  if((from&&!validDay(from))||(to&&!validDay(to))||(from&&to&&from>to))return Response.json({error:'Invalid range'},{status:400});
  const [{version,base},liveFx]=await Promise.all([
   readCalendarSnapshot(env.DB!,from,to),
   readCalendarFx(),
  ]);
  const requestedView=request && new URL(request.url).searchParams.get('view');
  const view=requestedView==='dashboard'||requestedView==='usage'||requestedView==='home'?requestedView:'full';
  const identity=view==='dashboard'?dashboardETag(version,liveFx.rate):`W/"cal:v3:${view}:${version}:${liveFx.rate??'none'}:${view==='full'?liveFx.checkedAt+':'+Number(liveFx.stale):''}"`;
  const etag=from||to?identity.slice(0,-1)+':'+(from||'')+':'+(to||'')+'"':identity;
  const headers={'Cache-Control':'public, max-age=0, must-revalidate','ETag':etag};
  if(matchesPublicETag(request,etag))return new Response(null,{status:304,headers});
  const projected=dashboardCalendar(base,liveFx);
  if(view==='dashboard')return Response.json(projected,{headers});
  if(view==='usage'){
   const days=base.days.map((d,index)=>({day:d.day,tokens:d.tokens,usage:d.usage,billing:projected.days[index].billing}));
   return Response.json({days,coverage:base.coverage,coverageApproximate:true},{headers});
  }
  if(view==='home'){
   const days=base.days.map((d,index)=>({day:d.day,tokens:d.tokens,tasksIncomplete:d.tasksIncomplete,projectsIncomplete:d.projectsIncomplete,billing:projected.days[index].billing}));
   return Response.json({days,coverage:base.coverage,totals:base.totals,coverageApproximate:true},{headers});
  }
  const days=base.days.map((d,index)=>({...d,billing:projected.days[index].billing,models:projected.days[index].models}));
  return Response.json({...base,days,coverageApproximate:true,liveFx},{headers});
 }catch{
  return Response.json({error:'Calendar unavailable'},{status:500,headers:{'Cache-Control':'no-store'}});
 }
}
