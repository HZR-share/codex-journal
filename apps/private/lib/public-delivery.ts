import {env} from 'cloudflare:workers';

export function normalizePublicSiteUrl(raw:unknown):string{
 if(typeof raw!=='string')return '';
 const trimmed=raw.trim().replace(/\/+$/,'');
 if(!trimmed)return '';
 try{
  const parsed=new URL(trimmed);
  if(parsed.search||parsed.hash||parsed.username||parsed.password)return '';
  if(parsed.protocol==='https:')return trimmed;
  if(parsed.protocol==='http:'&&(parsed.hostname==='127.0.0.1'||parsed.hostname==='localhost'))return trimmed;
 }catch{}
 return '';
}

// Only the explicit acknowledgement from the paired publication endpoint
// confirms a write. A gateway can return a successful HTML response instead.
export async function deliverPublicPayload(path:'/api/publish'|'/api/calendar/publish',payload:unknown){
 const envMap=env as unknown as Record<string,unknown>;
 const url=normalizePublicSiteUrl(envMap.PUBLIC_SITE_URL);
 const key=typeof envMap.PUBLIC_WRITE_KEY==='string'?envMap.PUBLIC_WRITE_KEY.trim():'';
 if(!url||!key)throw Error('公开站连接尚未配置');
 const response=await fetch(url+path,{
  method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
  body:JSON.stringify(payload),redirect:'manual',signal:AbortSignal.timeout(5000)
 }).catch(()=>{throw Error('无法连接公开站');});
 if(!response.ok)throw Error(`公开站返回 ${response.status}`);
 const receipt=await response.json<{ok?:boolean}>().catch(()=>null);
 if(receipt?.ok!==true)throw Error('未收到公开站确认');
}
