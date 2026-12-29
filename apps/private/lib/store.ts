import { env } from 'cloudflare:workers';
import { dayKey, Note, Usage } from './journal';
export function db(){if(!env.DB)throw Error('数据库尚未连接');return env.DB;}
// One read-only D1 batch keeps related results on the same snapshot. Each
// statement corresponds to one row type in the caller's tuple, in order.
export type ReadStatements<Rows extends unknown[]>={[I in keyof Rows]:D1PreparedStatement};
export async function readBatch<Rows extends unknown[]>(statements:ReadStatements<Rows>){
 const results=await db().batch(statements);
 return results.map(result=>result.results) as {[I in keyof Rows]:Rows[I][]};
}
export function json(value:unknown,status=200){return Response.json(value,{status,headers:{'Cache-Control':'no-store'}});}
export function writeGuard(req:Request){const origin=req.headers.get('origin');if(origin&&origin!==new URL(req.url).origin)throw Error('不允许跨站写入');if(!req.headers.get('content-type')?.includes('application/json'))throw Error('需要 JSON 请求');}
export async function body(req:Request){
 const text=await req.text();
 if(text.length>2_000_000)throw Error('请求过大');
 let parsed;
 try{parsed=JSON.parse(text);}catch{throw Error('JSON 格式无效');}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('请求格式无效');
 return parsed;
}
export function validDay(d:unknown):d is string{return typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&!isNaN(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;}
export async function getNote(day:string):Promise<Note|null>{const row=await db().prepare('SELECT payload FROM notes WHERE day=?').bind(day).first<{payload:string}>();return row?JSON.parse(row.payload):null;}
export async function putNote(note:Note,expected:number){const q=db().prepare('INSERT INTO notes(day,payload,version) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET payload=excluded.payload,version=excluded.version WHERE notes.version=?').bind(note.day,JSON.stringify(note),note.version,expected);const r=await q.run();if(!r.meta.changes)throw Error('日记已有新版本，请刷新后再试');return note;}
export function safeJsonParse<T=unknown>(raw:string|null|undefined):T|null{
 if(!raw)return null;
 try{return JSON.parse(raw) as T;}catch{return null;}
}
export async function setting<T=unknown>(key:string,value?:T):Promise<T|null>{if(value!==undefined){await db().prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(value)).run();return value;}const r=await db().prepare('SELECT value FROM settings WHERE key=?').bind(key).first<{value:string}>();return safeJsonParse<T>(r?.value);}
const MIN_USAGE_MS=Date.UTC(2000,0,1);
export function cleanUsage(e:Record<string,unknown>):Usage{
 const occurred=new Date(String(e.occurred));if(isNaN(occurred.getTime())||occurred.getTime()<MIN_USAGE_MS||occurred.getTime()>Date.now()+600000)throw Error('无效的用量时间');
 const day=dayKey(occurred);if(!validDay(day))throw Error('无效的用量时间');
 const num=(k:string)=>{const n=e[k];if(typeof n!=='number'||!Number.isSafeInteger(n)||n<0)throw Error('无效的 Token 数值');return n;};
 const input=num('input'),output=num('output'),cached=num('cached'),reasoning=num('reasoning'),total=num('total');if(total!==input+output||cached>input||reasoning>output)throw Error('Token 构成不一致');
 const str=(k:string,max:number,required=true)=>{const s=String(e[k]??'').trim();if(required&&!s)throw Error('缺少字段 '+k);return s.slice(0,max);};
 return {id:str('id',200),day,occurred:occurred.toISOString(),thread:str('thread',200),title:str('title',300),summary:str('summary',1500,false),project:str('project',120),model:str('model',100),input,output,cached,reasoning,total};
}
export function revision(n:Note){return {title:n.title,body:n.body,source:n.source,at:n.at,version:n.version};}
export function errorResponse(e:unknown){const message=e instanceof Error?e.message:'';const known=/Token|JSON|请求|字段|日期|日记|跨站|时间|版本|队列|摘要|任务|记录|字符|操作|单价|价格|汇率|模型|分页|来源|用量|项目|标题|正文|定时|回填|核验/.test(message);return json({error:known?message:'暂时无法处理，请稍后重试'},known?400:500);}
