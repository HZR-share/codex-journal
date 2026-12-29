import {repairUsage} from '../../../lib/repair-usage';
import {body,db,json,writeGuard,errorResponse} from '../../../lib/store';
import {readServerCoverage} from '../../../lib/history-policy';

// Compatibility endpoint: report anonymous hours without changing retention or publishing.
export async function POST(req:Request){
 try{
  writeGuard(req);
  if(new URL(req.url).searchParams.get('mode')==='dual-usage'){
   const input=await body(req);
   return repairUsage(input.action,input.pairs);
  }
  const [coverage,remaining]=await Promise.all([readServerCoverage(),db().prepare(
   "SELECT count(DISTINCT substr(occurred,1,13)) n FROM events WHERE id GLOB 'retained:*'"
  ).first()]);
  return json({ok:true,detailsFrom:null,coverage,remaining});
 }catch(e){return errorResponse(e);}
}
