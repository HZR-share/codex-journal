import { overviewReport } from '../../../lib/billing-report';
import { errorResponse, json } from '../../../lib/store';

export async function GET(req: Request) {
 try {
  const query=new URL(req.url).searchParams;
  const feeOnly=query.get('view')==='fee';
  const {payload}=await overviewReport(query,{feeOnly});
  return json(payload);
 } catch (e) {
  const response=errorResponse(e);
  if(response.status>=500){
   // Classify failures without logging SQL, filter values, or request headers.
   const message=e instanceof Error?e.message:'';
   const reason=/too many|limit|overload|rate.exceeded/i.test(message)?'limit':
    /different request|I\/O object|request context/i.test(message)?'context':
    /timeout|timed out/i.test(message)?'timeout':
    /D1|SQLite/i.test(message)?'database':
    e instanceof TypeError?'type':e instanceof RangeError?'range':'unexpected';
   console.warn('Overview unavailable',reason);
  }
  return response;
 }
}
