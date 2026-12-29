type Part={index:number;count:number};
export function parsePart(raw:unknown):Part|undefined {
 if(raw===undefined)return;
 const p=raw as Part;
 if(!p||Object.keys(p).sort().join(',')!=='count,index'||!Number.isSafeInteger(p.index)||!Number.isSafeInteger(p.count)||p.count<2||p.count>10000||p.index<0||p.index>=p.count)throw Error('Invalid part');
 return p;
}

// Row 1 is the published manifest. Other rows are immutable, sanitized pages.
// A retry may fill a gap, but cannot overwrite a newer or conflicting page.
export async function stagePage(db:D1Database,version:number,payload:string,part:Part){
 const {index,count}=part;
 const content=JSON.parse(payload);
 const {days}=content;
 if(!days.length||index>0&&(content.coverage.length||content.periods||content.totals))return false;
 const page=JSON.stringify({index,count,first:days[0].day,last:days.at(-1).day,...content});
 await db.prepare(`INSERT INTO public_calendar(id,version,payload)
 SELECT coalesce((SELECT max(id) FROM public_calendar),1)+1,?,?
 WHERE NOT EXISTS(SELECT 1 FROM public_calendar WHERE id=1 AND version>=?)
 AND NOT EXISTS(SELECT 1 FROM public_calendar WHERE id<>1 AND version=? AND json_extract(payload,'$.index')=?)`)
 .bind(version,page,version,version,index).run();
 const stored=await db.prepare("SELECT payload FROM public_calendar WHERE id<>1 AND version=? AND json_extract(payload,'$.index')=?").bind(version,index).first<{payload:string}>();
 if(stored?.payload!==page)return false;
 if(index!==count-1)return true;
 const parts=(await db.prepare(`SELECT json_extract(payload,'$.index') i,json_extract(payload,'$.count') n,
 json_extract(payload,'$.first') start,json_extract(payload,'$.last') end FROM public_calendar
 WHERE id<>1 AND version=? ORDER BY i`).bind(version).all<{i:number;n:number;start:string;end:string}>()).results;
 return parts.length===count&&parts.every((p,i)=>p.i===i&&p.n===count&&(!i||parts[i-1].end<p.start));
}

export async function assemblePages(db:D1Database,version:number,pages:number,from?:string,to?:string){
 const rows=(await db.prepare(`SELECT payload FROM public_calendar WHERE id<>1 AND version=? AND
 (json_extract(payload,'$.index')=0 OR (json_extract(payload,'$.last')>=? AND json_extract(payload,'$.first')<=?))
 ORDER BY json_extract(payload,'$.index')`).bind(version,from||'',to||'9999-12-31').all<{payload:string}>()).results;
 if(!rows.length||(!from&&!to&&rows.length!==pages))throw Error('Calendar changed during read');
 const data=rows.map(r=>JSON.parse(r.payload));
 const {coverage,periods,totals}=data[0];
 const days=data.flatMap(p=>p.days).filter(d=>(!from||d.day>=from)&&(!to||d.day<=to));
 return {days,coverage,...(!from&&!to?{periods,totals}:{})};
}
