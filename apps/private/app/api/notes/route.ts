import {readDay} from '../../../lib/reading-day';
import { body,db,errorResponse,getNote,json,putNote,revision,setting,validDay,writeGuard } from '../../../lib/store';
import { Note,dayKey } from '../../../lib/journal';

export async function GET(req:Request){
 try {
  const params=new URL(req.url).searchParams;
  const day=params.get('day');
  if(!validDay(day))return json({error:'无效日期'},400);
  if(params.get('view')==='versions'){

   return json({day,note:await getNote(day)});
  }
  return json(await readDay(day));
 }catch(e){return errorResponse(e);}
}
export async function POST(req:Request){try{writeGuard(req);const b=await body(req);if(!validDay(b.day)||b.day>dayKey())throw Error('无效日期');const old=await getNote(b.day);if((old?.version||0)!==b.version)return json({error:'日记已有新版本，请刷新后再试'},409);
 const n:Note=old||{day:b.day,title:'',body:'',source:'manual',at:new Date().toISOString(),version:0,history:[]};
 if(b.action==='request'){const s=await setting<{enabled?:boolean}>('schedule');if(!s?.enabled)throw Error('定时生成尚未启用');const exists=await db().prepare('SELECT 1 n FROM events WHERE day=? LIMIT 1').bind(b.day).first<{n:number}>();if(!exists)throw Error('当天还没有任务记录');n.requested=true;n.version++;try{await putNote(n,b.version);}catch(e){if((e as Error).message.includes('新版本'))return json({error:(e as Error).message},409);throw e;}return json({note:n});}
 let title='',bodyText='',source='manual';
 if(b.action==='save'){title=String(b.title||'').trim();bodyText=String(b.body||'').trim();}
 else if(b.action==='restore'){const r=n.history.find(r=>r.version===b.target);if(!r)throw Error('历史版本不存在');title=r.title;bodyText=r.body;}
 else if(b.action==='candidate'){if(!n.candidate)throw Error('没有候选日记');title=n.candidate.title;bodyText=n.candidate.body;source='ai';n.candidate=null;}
 else throw Error('无效操作');
 if(!title||title.length>100||!bodyText||bodyText.length>6000)throw Error('标题需为 1–100 字，正文需为 1–6000 字');
 if(n.body)n.history.push(revision(n));n.title=title;n.body=bodyText;n.source=source;n.at=new Date().toISOString();n.version++;try{await putNote(n,b.version);}catch(e){if((e as Error).message.includes('新版本'))return json({error:(e as Error).message},409);throw e;}return json({note:n});
 }catch(e){return errorResponse(e);}}
