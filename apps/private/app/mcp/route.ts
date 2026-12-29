import { pending,writeProject,saveDraft,toolDefinitions } from '../../lib/automation';
import { body,getNote,json,validDay,writeGuard } from '../../lib/store';
export async function POST(req:Request){let id:unknown=null;try{writeGuard(req);const rpc=await body(req);id=rpc.id;if(rpc.method?.startsWith('notifications/'))return new Response(null,{status:202});let result:unknown;
 if(rpc.method==='server/discover')result={supportedVersions:['2026-07-28'],capabilities:{tools:{}}};
 else if(rpc.method==='initialize')result={protocolVersion:'2026-07-28',capabilities:{tools:{}},serverInfo:{name:'codex-journal',version:'1.0.0'}};
 else if(rpc.method==='tools/list')result={tools:toolDefinitions};
 else if(rpc.method==='tools/call'){const name=rpc.params?.name,args=rpc.params?.arguments||{};let value:unknown;
 try{if(name==='journal_pending')value=await pending(args);else if(name==='journal_save_project_name')value=await writeProject(args);else if(name==='journal_save_draft'){if(!validDay(args.day))throw Error('无效日期');value=await saveDraft(args);}else if(name==='journal_read_note'){if(!validDay(args.day))throw Error('无效日期');value=await getNote(args.day);}else throw Error('未知工具');result={content:[{type:'text',text:JSON.stringify(value)}]};}catch(e){result={isError:true,content:[{type:'text',text:(e as Error).message}]};}}
 else return json({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}},200);
 return json({jsonrpc:'2.0',id,result});
 }catch{return json({jsonrpc:'2.0',id,error:{code:-32600,message:'Invalid request'}},400);}}
