import { db } from './store';

import { dayKey } from './journal';

type Row = {
    day:string; thread:string; title:string; summary:string; project:string;
    total:number; displayName:string; evidence:string;
};
type LegacyTask = Pick<Row,'thread'|'title'|'summary'|'project'|'total'>;
export type Material = { title:string; summary?:string; project?:string };

const rowsSql = `SELECT e.day,e.thread,max(e.title) title,max(e.summary) summary,e.project,
    sum(e.total) total,coalesce(max(p.name),e.project) displayName,
    json_group_array(DISTINCT json_array(e.title,e.summary)) evidence
    FROM events e LEFT JOIN thread_projects t ON t.thread=e.thread
    LEFT JOIN projects p ON p.id=t.project_id`;
const groupSql = ' GROUP BY e.day,e.thread,e.project ORDER BY e.day DESC,e.thread,e.project';

export async function writingRows(day?:string,today=dayKey()) {
    const rows = await db().prepare(rowsSql + (day ? ' WHERE e.day=?' : ' WHERE e.day<=?') + groupSql)
        .bind(...(day ? [day] : [today])).all<Row>();
    return groupDays(rows.results);
}

function groupDays(rows:Row[]) {
    const days = new Map<string,Row[]>();
    for (const row of rows) {
        const tasks = days.get(row.day) ?? [];
        tasks.push(row);
        days.set(row.day,tasks);
    }
    return days;
}

async function digest(value:unknown) {
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}

export async function writingInput(rows:Row[]) {
    const tasks:LegacyTask[] = [];
    const identities = new Set<string>();
    const material = new Map<string,Material>();
    for (const {thread,title,summary,project,total,displayName,evidence} of rows) {
        // Preserve the original key order for notes signed by the previous writer.
        tasks.push({thread,title,summary,project,total});
        for (const [name,detail] of JSON.parse(evidence) as [string,string][]) {
            identities.add(JSON.stringify([name,detail,project]));
            const item = {title:name,...(detail?{summary:detail}:{}),...(displayName?{project:displayName}:{})};
            material.set(JSON.stringify(item),item);
        }
    }
    // Counts, row order and display-only renames are not writing changes.
    const fingerprint = 'w2:' + await digest([...identities].sort());
    return {fingerprint,tasks,material:[...material.values()],legacy:()=>digest(tasks)};
}

export const baselinePrefix = 'journal-writing-v2:';

// Before an upload can change a legacy total, remember its *verified* material.
// Never rewrite the user's note, version, or history to perform this transition.
export async function rememberLegacyMaterial(days:string[]) {
    if (!days.length) return;
    const matches = await db().prepare(`SELECT day,json_extract(payload,'$.fingerprint') fingerprint FROM notes
        WHERE day IN (SELECT value FROM json_each(?)) AND length(json_extract(payload,'$.fingerprint'))=64
        AND NOT EXISTS (SELECT 1 FROM settings s WHERE s.key=?||notes.day)`)
        .bind(JSON.stringify([...new Set(days)]),baselinePrefix).all<{day:string;fingerprint:string}>();
    if (!matches.results.length) return;
    const rows = await db().prepare(rowsSql + ' WHERE e.day IN (SELECT value FROM json_each(?))' + groupSql)
        .bind(JSON.stringify(matches.results.map(row=>row.day))).all<Row>();
    const grouped = groupDays(rows.results);
    const writes:D1PreparedStatement[] = [];
    for (const {day,fingerprint} of matches.results) {
        const data = await writingInput(grouped.get(day) ?? []);
        if (await data.legacy() === fingerprint) {
            writes.push(db().prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)')
                .bind(baselinePrefix+day,JSON.stringify({legacy:fingerprint,content:data.fingerprint})));
        }
    }
    if (writes.length) await db().batch(writes);
}

