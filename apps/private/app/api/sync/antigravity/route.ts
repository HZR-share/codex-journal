import {syncUsage} from '../../../../lib/sync-usage';

export function POST(req:Request){return syncUsage(req,'antigravity');}
