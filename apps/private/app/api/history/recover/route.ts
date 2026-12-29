import {body,writeGuard,json,errorResponse} from '../../../../lib/store';
import {prepareRecovery,applyRecovery} from '../../../../lib/history-recovery';
import {reconcilePublicCalendar} from '../../../../lib/public-calendar';
export async function POST(req:Request){try{
 writeGuard(req);const b=await body(req);if(!['preview','apply'].includes(b.action))throw Error('无效操作');
 if(b.action==='preview'){const p=await prepareRecovery(b.entries);return json(p.already?{already:true,recoveredTokens:p.audit.recoveredTokens}:{already:false,fingerprint:p.fingerprint,recoveredTokens:p.recoveredTokens,buckets:p.buckets.map(b=>({day:b.before.day,hour:b.before.occurred.slice(0,13),before:b.before.total,remaining:b.remaining.total,models:b.models.map(m=>({model:m.model,tokens:m.counts.total}))}))});}
 const result=await applyRecovery(b.entries,b.fingerprint);let publication='retry';try{publication=await reconcilePublicCalendar();}catch{}
 return json({ok:true,already:result.already,recoveredTokens:result.audit.recoveredTokens,totalsUnchanged:true,publication});
 }catch(e){return errorResponse(e);}}
