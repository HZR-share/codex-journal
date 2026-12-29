import {readingNote} from './journal';
import {db,readBatch} from './store';

export async function readDay(day:string) {
    const [notes,projects]=await readBatch<[{payload:string},{name:string}]>([
        db().prepare('SELECT payload FROM notes WHERE day=?').bind(day),
        db().prepare(`SELECT coalesce(p.name,e.project) name FROM events e
            LEFT JOIN thread_projects t ON t.thread=e.thread LEFT JOIN projects p ON p.id=t.project_id
            WHERE e.day=? GROUP BY coalesce(p.name,e.project) ORDER BY min(e.occurred) LIMIT 5`)
            .bind(day),
    ]);
    const note=notes[0] && JSON.parse(notes[0].payload);
    return {
        day, note:note?readingNote(note):null, hasActivity:projects.length>0,
        projects:projects.map(row=>row.name).filter(Boolean).slice(0,4),
    };
}
