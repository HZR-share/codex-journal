import {usageReport} from '../../../lib/usage-report';
import {errorResponse,json} from '../../../lib/store';

export async function GET(req:Request){try{return json(await usageReport(new URL(req.url).searchParams));}catch(e){return errorResponse(e);}}
