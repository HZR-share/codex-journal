import {db} from './store';
export type CoverageRange={start:string;end:string};

const COVERAGE_UNION=`(
 SELECT (SELECT min(day) FROM events) start,(SELECT max(day) FROM events) end
 UNION ALL SELECT coverage_start,coverage_end FROM devices
 UNION ALL SELECT json_extract(value,'$.start'),json_extract(value,'$.end') FROM settings WHERE key='server_coverage' AND json_valid(value)
) WHERE start IS NOT NULL AND end IS NOT NULL`;

// Pure read-only coverage lookup for GET hot paths (O(log N) index seeks, zero D1 writes).
export async function readServerCoverage():Promise<CoverageRange[]>{
 const row=await db().prepare(`SELECT min(start) start,max(end) end FROM ${COVERAGE_UNION}`).first<{start:string|null;end:string|null}>();
 return row?.start&&row?.end?[{start:row.start,end:row.end}]:[];
}

// Write-path coverage sync: persists server_coverage only when the range actually expands.
export async function serverCoverage():Promise<CoverageRange[]>{
 const row=await db().prepare(`SELECT min(start) start,max(end) end,(SELECT value FROM settings WHERE key='server_coverage') stored FROM ${COVERAGE_UNION}`).first<{start:string|null;end:string|null;stored:string|null}>();
 if(!row?.start||!row?.end)return [];
 const next={start:row.start,end:row.end};
 if(row.stored!==JSON.stringify(next)){
  await db().prepare(`INSERT INTO settings(key,value)
   SELECT 'server_coverage',json_object('start',min(start),'end',max(end)) FROM (
   SELECT (SELECT min(day) FROM events) start,(SELECT max(day) FROM events) end
   UNION ALL SELECT coverage_start,coverage_end FROM devices
   UNION ALL SELECT json_extract(value,'$.start'),json_extract(value,'$.end') FROM settings WHERE key='server_coverage' AND json_valid(value)
   ) WHERE start IS NOT NULL AND end IS NOT NULL
   HAVING min(start) IS NOT NULL
   ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<>excluded.value`).run();
 }
 return [next];
}
