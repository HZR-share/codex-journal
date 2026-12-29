import { pending,writeProject,saveDraft } from '../../../lib/automation';
import { body,errorResponse,getNote,json,validDay,writeGuard } from '../../../lib/store';
// Owner-private Site service access authenticates unattended callers at dispatch.
// MCP has a separate OAuth boundary, so service updates use this shared writer.
export async function POST(req:Request){try{writeGuard(req);const b=await body(req);if(b.action==='pending')return json(await pending(b));if(b.action==='saveProjectName')return json(await writeProject(b));if(!validDay(b.day))throw Error('无效日期');if(b.action==='save')return json(await saveDraft(b));if(b.action==='read')return json({note:await getNote(b.day)});throw Error('无效操作');}catch(e){return errorResponse(e);}}
