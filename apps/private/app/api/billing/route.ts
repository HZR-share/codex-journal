import {json,errorResponse} from '../../../lib/store';
import {billingReport} from '../../../lib/billing-report';
export async function GET(req:Request){try{return json(await billingReport(new URL(req.url).searchParams));}catch(e){return errorResponse(e);}}
