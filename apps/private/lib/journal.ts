import {timeZone} from './preferences.ts';
export type Usage = { source?: string; projectId?: string; id: string; day: string; occurred: string; thread: string; title: string; summary: string; project: string; model: string; input: number; cached: number|null; output: number; reasoning: number|null; total: number };
export type Revision = { title: string; body: string; source: string; at: string; version: number };
export type Note = Revision & { day: string; history: Revision[]; candidate?: Revision | null; requested?: boolean; fingerprint?: string };
export function readingNote(note:Note) {
    const {day,title,body,source,at,version,requested}=note;
    return {day,title,body,source,at,version,requested,hasCandidate:!!note.candidate};
}
export type Device = { id: string; name: string; synced_at: string; coverage_start: string; coverage_end: string; client?:string; hostName?:string };
export type Dataset = { coverageApproximate?:boolean; coverage?: {start:string;end:string}[]; projects?: import('./journal-types').Project[]; events: Usage[]; notes: Note[]; devices: Device[]; years: number[]; schedule?: { enabled: boolean; time: string }; detailsFrom?: string | null; error?: string };
export const journalDataPath = (year: number, full: boolean) =>
    full ? '/api/data?year=' + year : '/api/data?scope=workspace';
export const TZ = timeZone;
const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export function dayKey(d: Date | number = new Date()): string { return dayFormatter.format(d); }
export function dayDate(s: string): Date { return new Date(s + 'T12:00:00Z'); }
export function addDays(s: string, n: number): string { const d = dayDate(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); }
export function daysBetween(a: string, b: string): string[] { const out: string[] = []; for (let s = a; s <= b; s = addDays(s, 1)) out.push(s); return out; }
export function monday(s: string): string { return addDays(s, -((dayDate(s).getUTCDay() + 6) % 7)); }
export function fmt(n: number): string { if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + 'M'; if (n >= 1000) return (n / 1000).toFixed(n >= 1e5 ? 0 : 1) + 'K'; return String(n); }
export function sum(es: Usage[], field: keyof Pick<Usage, 'total' | 'input' | 'cached' | 'output' | 'reasoning'> = 'total'): number { return es.reduce((s, e) => s + (e[field] || 0), 0); }
export function heat(n: number, max: number): number { return n <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(n / Math.max(max, 1)) * 4))); }
export function daily(es: Usage[]): Map<string, number> { const m = new Map<string, number>(); for (const e of es) m.set(e.day, (m.get(e.day) || 0) + e.total); return m; }
export function taskGroups(es: Usage[]): Usage[] { const m = new Map<string, Usage>(); for (const e of es.filter(e=>e.thread)) { const k = e.thread; const old = m.get(k); if (old) { if(old.model!==e.model)old.model='多个模型'; old.input += e.input; old.cached = old.cached===null||e.cached===null?null:old.cached+e.cached; old.output += e.output; old.reasoning = old.reasoning===null||e.reasoning===null?null:old.reasoning+e.reasoning; old.total += e.total; if (e.occurred > old.occurred) { old.occurred = e.occurred; old.summary = e.summary || old.summary; } } else m.set(k, { ...e }); } return [...m.values()].sort((a, b) => b.occurred.localeCompare(a.occurred)); }
