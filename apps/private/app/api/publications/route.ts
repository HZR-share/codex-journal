import {json,body,writeGuard,errorResponse,setting} from '../../../lib/store';
import {publicationState} from '../../../lib/publications';
import {reconcilePublicCalendar} from '../../../lib/public-calendar';

export async function GET(){
 try{return json(await publicationState());}catch(e){return errorResponse(e);}
}
export async function POST(req:Request){
 try{
  writeGuard(req);
  const b=await body(req);
  if(b.action==='settings'&&typeof b.enabled==='boolean')await setting('public_enabled',b.enabled);
  else if(b.action!=='process')throw Error('无效操作');
  // Saving a preference can succeed even when delivery fails.
  const result=await reconcilePublicCalendar(true).catch(()=>'retry' as const);
  const state=await publicationState();
  return json({...state,result:state.settings.enabled?result:'disabled'});
 }catch(e){return errorResponse(e);}
}
