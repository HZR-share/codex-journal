'use client';
import {labelText,language} from '../lib/locale';
import {modelAmount,unit as moneyUnit} from '../lib/presentation';
import {timeZone} from '../lib/preferences';
import {FirstJournalDay} from '../components/journal-shared';
import Link from 'next/link';
import {readJournal} from '../lib/journal-request';
import {usageSources,usageSourceLabel,validPrivateUsageFilters} from '../lib/usage-source';
import {downloadReport,type ReportFilters} from '../lib/report-export';
import {journalLocation,syncJournalAddress,type JournalLocation} from '../lib/journal-location';
import {createEditorDraft,readEditorDraft,persistEditorDraft,canFinishEditor,type EditorDraft} from '../lib/editor-session';
import { JournalButton, JournalSelect } from '../components/journal-controls';
import { Alert } from '../components/ui/alert';
import { Card } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import {prefetchReadingDay, useReadingDay} from '../hooks/use-reading-day';
import { useJournalOnline, useJournalRefresh } from '../hooks/use-journal-refresh';
import {clearTabCache, readTabCache, writeTabCache, markJournalHydrated} from '../lib/tab-cache';
import {clearUsageCache, writeUsageCache} from '../lib/usage-cache';
import {billingCacheScope,validBillingReport,validTotal,type BillingReport} from '../lib/billing-client-cache';
import type {OverviewDay} from '../lib/billing-report';
import type {usageReport} from '../lib/usage-report';
import { feeMoney, resolveUsageRange, JournalPageHeading, NoteLoading, ScrollbarVisibility, ThemeToggle, useJournalTheme, WorkspaceLoading, RetainedPanel, OverviewStats, type ActivityExtent, FeeSummary, type FeeTotal, ActivityPanel, openUsageDay } from '../components/journal-shared';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '../components/ui/dialog';
import { useIsomorphicLayoutEffect } from '../components/journal-charts';
import { Toaster } from '../components/ui/sonner';
import { toast as notify } from 'sonner';
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Layers, Globe, ArrowRight, BookOpen, Check, Clock3, Command, Compass, Activity, Download, Edit3, Folder, History, LoaderCircle, Monitor, RefreshCw, Settings, Sparkles, Terminal, SlidersHorizontal } from 'lucide-react';
import { Dataset, dayKey, journalDataPath, Note, readingNote } from '../lib/journal';
import type { PrefetchFetch } from './workspace-panels';


const hkTimeFmt = new Intl.DateTimeFormat(language, { timeZone: timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
const shanghaiSyncFmt = new Intl.DateTimeFormat(language, { timeZone: timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const hkDateTimeFmt = new Intl.DateTimeFormat(language, { timeZone: timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function safeFormatDate(fmt: Intl.DateTimeFormat, value: string) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? fmt.format(ms) : '—';
}
const time = (s: string) => safeFormatDate(hkTimeFmt, s);
function safeDayKey(s: string) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? dayKey(new Date(ms)) : '—';
}

const NAV_ITEMS = [
    { id: 'journal', label: labelText('探索总览'), Icon: Compass },
    { id: 'usage', label: labelText('用量与费用'), Icon: Activity },
    { id: 'projects', label: labelText('项目总览'), Icon: Folder },
    { id: 'settings', label: labelText('设置'), Icon: Settings },
] as const;
const PAGES = ['journal', 'projects', 'usage', 'billing', 'settings'] as const;
const DEFAULT_REPORT_FILTERS: ReportFilters = { source: 'all', from: '', to: '', project: '', model: '' };
const EMPTY_FEE: FeeTotal = { usdPico: '0', cnyPico: '0', pricedTokens: 0, unpricedTokens: 0, cnyTokens: 0 };
const EMPTY_DAYS: { day: string; tokens: number }[] = [];
const PREFETCH_TTL_MS = 5_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const emptySubscribe = () => () => {};
function useHydrated() {
    return useSyncExternalStore(emptySubscribe, () => true, () => false);
}

export type HomeMetadata = Pick<Dataset,'devices'|'years'|'coverage'|'schedule'|'detailsFrom'> & {projects:NonNullable<Dataset['projects']>;models:string[]};
export type WorkspaceMetadata = Pick<HomeMetadata, 'projects' | 'devices'>;
const empty = ():HomeMetadata => ({devices:[],years:[],models:[],projects:[]});
type ReadingDay={day:string;note:ReturnType<typeof readingNote>|null;hasActivity:boolean;projects:string[]};
const validReadingDay=(v:unknown):v is ReadingDay=>{
    const row=v as ReadingDay|null;
    return !!row && typeof row.day==='string' && Array.isArray(row.projects)
        && row.projects.every(name => typeof name === 'string') && typeof row.hasActivity==='boolean' &&
        (row.note===null || row.note?.day===row.day && typeof row.note.body==='string');
};
type VersionDay={day:string;note:Note|null};
const validVersionDay=(v:unknown):v is VersionDay=>{
    const row=v as VersionDay|null;
    return !!row && typeof row.day==='string' && (row.note===null || row.note?.day===row.day && Array.isArray(row.note.history));
};
type DaySummary = Pick<OverviewDay,'day'|'tokens'> & Partial<Pick<OverviewDay,'models'>>;
export type OverviewData = {days?:DaySummary[];tokens:number;activeDays:number;tasks:number;projects:number;tasksIncomplete?:boolean;projectsIncomplete?:boolean;hasRecords:boolean;fee?:FeeTotal;liveFx?:import('../lib/live-fx').LiveFx};
type CachedOverview = {query:string;data:OverviewData};
const validMetadata=(v:unknown):v is HomeMetadata=>{
    const x=v as HomeMetadata|null;
    return !!x && Array.isArray(x.devices) && x.devices.every(device => device
        && typeof device.synced_at === 'string' && Number.isFinite(Date.parse(device.synced_at)))
        && Array.isArray(x.projects) && x.projects.every(project => project && typeof project.id === 'string'
            && typeof project.name === 'string' && (project.last_active == null || typeof project.last_active === 'string'))
        && Array.isArray(x.years) && x.years.every(Number.isInteger)
        && Array.isArray(x.models) && x.models.every(model => typeof model === 'string')
        && (x.coverage === undefined || (Array.isArray(x.coverage)
            && x.coverage.every(range => range && typeof range.start === 'string' && typeof range.end === 'string')))
        && (x.detailsFrom === undefined || x.detailsFrom === null || typeof x.detailsFrom === 'string');
};
function validDaySummary(d: DaySummary) {
    if (!d || !DAY_RE.test(d.day) || !Number.isSafeInteger(d.tokens) || d.tokens < 0) return false;
    if (d.models === undefined) return true;
    if (!Array.isArray(d.models)) return false;
    let remaining = d.tokens;
    const names = new Set<string>();
    for (const m of d.models) {
        if (!m || typeof m.name !== 'string' || !m.name || names.has(m.name)
            || !Number.isSafeInteger(m.tokens) || m.tokens <= 0 || m.tokens > remaining
            || !Number.isSafeInteger(m.unpricedTokens) || m.unpricedTokens < 0 || m.unpricedTokens > m.tokens
            || (m.cnyPico !== null && (typeof m.cnyPico !== 'string' || !/^\d{1,40}$/.test(m.cnyPico)))) return false;
        remaining -= m.tokens;
        names.add(m.name);
    }
    return remaining === 0;
}
function validOverview(value: unknown): value is OverviewData {
    const report = value as Partial<OverviewData> | null;
    return !!report && typeof report.hasRecords === 'boolean' && validTotal(report.fee)
        && [report.tokens, report.activeDays, report.tasks, report.projects].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
        && Array.isArray(report.days) && report.days.every(validDaySummary);
}
function validOverviewCache(value: unknown): value is CachedOverview {
    const entry = value as Partial<CachedOverview> | null;
    return !!entry && typeof entry.query === 'string' && validOverview(entry.data);
}

const dailyNumber = new Intl.NumberFormat(language);
const DailyModels = memo(function DailyModels({day, summary, pending, failed}: {
    day: string; summary?: DaySummary; pending: boolean; failed: boolean;
}) {
    return <Card className="panel daily-models" aria-label={labelText('当日模型')} aria-busy={pending}>
        <div className="panel-top">
            <div className="panel-title"><Layers size={17}/><h2>{labelText('当日模型')}</h2></div>
            <span className="model-count" data-day={day}>{summary?.models?.length ? summary.models.length + ' 个模型' : null}</span>
        </div>
        <div className="daily-model-scroll panel-reveal" key={day} role="region" tabIndex={0} aria-label={labelText('当日模型用量与费用')}>
            {summary?.models?.length ? <table>
                <thead><tr><th scope="col">{labelText('模型')}</th><th scope="col">{labelText('用量占比')}</th><th scope="col">{labelText('Token 用量')}</th><th scope="col">{labelText('预估费用')}</th></tr></thead>
                <tbody>{summary.models.map(m => {
                    const share = 100*m.tokens/summary.tokens;
                    return <tr key={m.name}>
                        <th scope="row" title={m.name}>{m.name}</th>
                        <td><div className="model-proportion"><span aria-hidden="true"><i style={{width:share+'%'}}/></span>
                            {share<0.01?'<0.01':share.toFixed(2)}%</div></td>
                        <td>{dailyNumber.format(m.tokens)}</td>
                        <td>{modelAmount(m)===null ? '—' :
                            moneyUnit+feeMoney(modelAmount(m)!)}</td>
                    </tr>;
                })}</tbody>
            </table> : pending ? <div className="chart-loading" aria-label={labelText('模型用量')}/> : <p className="empty-state">{failed?'模型用量暂不可用':summary?.tokens?labelText('暂无模型明细'):labelText('当天暂无用量记录')}</p>}
        </div>
    </Card>;
});

const ReportNav = memo(function ReportNav({
    current,
    active,
    lastTabRef,
    onUsage,
    onBilling,
    onWarmBilling,
}: {
    current: 'usage' | 'billing';
    active: boolean;
    lastTabRef: React.RefObject<'usage' | 'billing' | null>;
    onUsage?: () => void;
    onBilling?: () => void;
    onWarmBilling?: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useIsomorphicLayoutEffect(() => {
        const node = ref.current;
        if (!node) return;
        let raf1 = 0;
        let raf2 = 0;
        let cancelled = false;
        const place = (target: HTMLElement) => {
            node.style.setProperty('--pill-x', target.offsetLeft + 'px');
            node.style.setProperty('--pill-y', target.offsetTop + 'px');
            node.style.setProperty('--pill-w', target.offsetWidth + 'px');
            node.style.setProperty('--pill-h', target.offsetHeight + 'px');
        };
        const sync = () => {
            if (cancelled || !active) return;
            const currentEl = node.querySelector<HTMLElement>('[aria-current="page"]');
            if (currentEl && currentEl.offsetWidth > 0) place(currentEl);
        };
        const currentEl = node.querySelector<HTMLElement>('[aria-current="page"]');
        if (!active || !currentEl || currentEl.offsetWidth === 0) {
            delete node.dataset.pillReady;
            delete node.dataset.pillAnimate;
            return;
        }
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const fromOther = lastTabRef.current !== null && lastTabRef.current !== current;
        const otherEl = fromOther ? node.querySelector<HTMLElement>('button') : null;
        if (fromOther && !reduced && otherEl && otherEl.offsetWidth > 0) {
            delete node.dataset.pillAnimate;
            place(otherEl);
            node.dataset.pillReady = 'true';
            lastTabRef.current = current;
            raf1 = requestAnimationFrame(() => {
                if (cancelled || !node.isConnected) return;
                node.dataset.pillAnimate = 'true';
                raf2 = requestAnimationFrame(() => {
                    if (!cancelled && node.isConnected) place(currentEl);
                });
            });
        } else {
            place(currentEl);
            node.dataset.pillReady = 'true';
            lastTabRef.current = current;
            raf1 = requestAnimationFrame(() => {
                if (!cancelled && node.isConnected) node.dataset.pillAnimate = 'true';
            });
        }
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
        observer?.observe(node);
        document.fonts?.ready.then(sync).catch(() => {});
        return () => {
            cancelled = true;
            cancelAnimationFrame(raf1);
            cancelAnimationFrame(raf2);
            observer?.disconnect();
        };
    }, [current, active, lastTabRef]);

    return (
        <div ref={ref} className="report-nav sliding-track" role="group" aria-label={labelText('报表视图')}>
            {current === 'usage' ? (
                <>
                    <span aria-current="page">{labelText('用量分析')}</span>
                    <JournalButton onPointerEnter={onWarmBilling} onFocus={onWarmBilling} onClick={onBilling}>{labelText('费用明细')}</JournalButton>
                </>
            ) : (
                <>
                    <JournalButton onClick={onUsage}>{labelText('用量分析')}</JournalButton>
                    <span aria-current="page">{labelText('费用明细')}</span>
                </>
            )}
        </div>
    );
});

type PrefetchEntry = {
    promise: Promise<unknown>;
    controller: AbortController;
    expiresAt: number;
    retain: boolean;
    consumed: boolean;
};

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
    return readJournal(path, signal, async response => {
        const text = await response.text();
        let result: (T & { error?: string }) | null = null;
        if (text) {
            try { result = JSON.parse(text) as T & { error?: string }; }
            catch {
                if (!response.ok) throw Error(response.status === 401 ? labelText('登录状态已过期，请刷新页面') : `暂时无法加载记录（HTTP ${response.status}）`);
                throw Error('响应数据格式无效，请刷新重试');
            }
        }
        if (!response.ok) throw Error(result?.error || (response.status === 401 ? labelText('登录状态已过期，请刷新页面') : `暂时无法加载记录（HTTP ${response.status}）`));
        if (result === null) throw Error('响应数据为空，请刷新重试');
        return result;
    });
}

const NoteCard = memo(function NoteCard({
    date,
    today,
    onHome,
    hydrated,
    overviewRevision,
    initialReading,
    filterCount,
    projectOptions,
    scheduleEnabled,
    draftsRef,
    volatileDraftsRef,
    onEditingChange,
    onRetryOverview,
    onSelectRelatedProject,
}: {
    date: string;
    today: string;
    onHome: boolean;
    hydrated: boolean;
    overviewRevision: number;
    initialReading: ReadingDay | null;
    filterCount: number;
    projectOptions: HomeMetadata['projects'];
    scheduleEnabled: boolean;
    draftsRef: React.RefObject<Map<string, EditorDraft>>;
    volatileDraftsRef: React.RefObject<Set<string>>;
    onEditingChange: (editing: boolean) => void;
    onRetryOverview: () => void;
    onSelectRelatedProject: (name: string) => void;
}) {
    const [editingDate, setEditingDate] = useState<string | null>(null);
    const [historyDate, setHistoryDate] = useState<string | null>(null);
    const [candidateDate, setCandidateDate] = useState<string | null>(null);
    const [historyVersionState, setHistoryVersionState] = useState<{ date: string; version: number } | null>(null);

    const editing = editingDate === date;
    const history = historyDate === date;
    const candidatePreview = candidateDate === date;
    const historyVersion = historyVersionState?.date === date ? historyVersionState.version : null;

    useEffect(() => {
        onEditingChange(editing);
    }, [editing, onEditingChange]);
    useEffect(() => () => { onEditingChange(false); }, [onEditingChange]);

    const editorSession = useRef(0);
    const focusEditor = useRef<{ day: string; target: 'title' | 'opener' } | null>(null);
    useEffect(() => {
        const pending = focusEditor.current;
        if (!pending) return;
        focusEditor.current = null;
        if (pending.day !== date || !onHome) return;
        const selector = pending.target === 'title' ? '.note-editor input' : '[data-edit-note]';
        const panel = document.getElementById('selected-note');
        (panel?.querySelector<HTMLElement>(selector) ?? panel)?.focus();
    }, [date, editing, onHome]);

    const currentDate = useRef(date);
    useEffect(() => { currentDate.current = date; }, [date]);

    const setEditing = useCallback((open: boolean) => setEditingDate(open ? currentDate.current : null), []);
    const setHistory = useCallback((open: boolean) => setHistoryDate(open ? currentDate.current : null), []);
    const setCandidatePreview = useCallback((open: boolean) => setCandidateDate(open ? currentDate.current : null), []);
    const setHistoryVersion = useCallback((v: number | null) => setHistoryVersionState(v === null ? null : { date: currentDate.current, version: v }), []);

    const draftKey = date;
    const [editorBase, updateDraft] = useState<EditorDraft>({ title: '', body: '', baseVersion: 0, session: 0 });
    const [draftMap, setDraftMap] = useState<Record<string, { value: EditorDraft; stored: boolean } | null>>({});
    const localDraft = draftMap[date];
    const storageFailed = localDraft?.stored === false;

    const savedDraftForDate = useMemo(
        () => localDraft === undefined && hydrated ? readEditorDraft(date) : localDraft?.value ?? null,
        [localDraft, date, hydrated],
    );
    const draftAvailable = !!savedDraftForDate;
    const draft = savedDraftForDate ?? editorBase;

    const setDraft = useCallback((next: EditorDraft) => {
        draftsRef.current.set(draftKey, next);
        const stored = persistEditorDraft(draftKey, next);
        if (stored) volatileDraftsRef.current.delete(draftKey);
        else volatileDraftsRef.current.add(draftKey);
        setDraftMap(prev => ({ ...prev, [draftKey]: { value: next, stored } }));
    }, [draftKey, draftsRef, volatileDraftsRef]);

    const clearDraft = useCallback((day: string) => {
        draftsRef.current.delete(day);
        volatileDraftsRef.current.delete(day);
        persistEditorDraft(day, null);
        // null is an explicit deletion. Only unseen dates may read storage.
        setDraftMap(prev => ({ ...prev, [day]: null }));
    }, [draftsRef, volatileDraftsRef]);

    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const mountedRef = useRef(true);
    const actionControllerRef = useRef<AbortController | null>(null);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            actionControllerRef.current?.abort();
        };
    }, []);
    const reviewOpener = useRef<HTMLElement | null>(null);

    const reading = useReadingDay(date, onHome, overviewRevision, 'codex-journal:private-reading:v1', validReadingDay, undefined, initialReading);
    const note = reading.value?.note ?? undefined;
    const versions = useReadingDay(date, onHome && (history || candidatePreview), overviewRevision, 'codex-journal:private-versions:v1', validVersionDay, 'versions');
    const comparedNote = versions.value?.note;

    async function action(op: string, fields: Record<string, unknown> = {}) {
        if (savingRef.current) return;
        if (!reading.verified) {
            notify('请先刷新数据，再修改手记。');
            return;
        }
        const targetDay = date, targetSession = editorSession.current, targetDraft = draftsRef.current.get(draftKey) ?? draft;
        const finishEditor = (version: number) => {
            if ((op === 'restore' || op === 'candidate') && currentDate.current === targetDay) { setHistory(false); setCandidatePreview(false); }
            if (op !== 'save') return;
            const latest = draftsRef.current.get(targetDay);
            if (latest && latest.session !== targetDraft.session) return;
            if (latest && (latest.title !== fields.title || latest.body !== fields.body)) {
                setDraft({ ...latest, baseVersion: version });
                return;
            }
            clearDraft(targetDay);
            const currentSession = editorSession.current;
            if (currentDate.current === targetDay && targetSession === currentSession &&
                document.activeElement?.closest('#selected-note .note-editor')) {
                focusEditor.current = { day: targetDay, target: 'opener' };
            }
            setEditingDate(openDay => openDay && canFinishEditor(
                { date: targetDay, session: targetSession }, { date: openDay, session: currentSession }, targetDraft,
            ) ? null : openDay);
        };
        const controller = new AbortController();
        actionControllerRef.current = controller;
        const timer = window.setTimeout(() => controller.abort(), 20_000);
        savingRef.current = true;
        setSaving(true);
        try {
            const r = await fetch('/api/notes', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    action: op,
                    day: targetDay,
                    version: op === 'save' ? targetDraft.baseVersion : (op === 'restore' || op === 'candidate' ? comparedNote?.version : note?.version) || 0,
                    ...fields,
                }),
            });
            const d = await r.json() as { error?: string; note: Note };
            if (!r.ok) {
                if (r.status === 409) onRetryOverview();
                throw Error(d.error || labelText('操作失败'));
            }
            if (d.note?.day !== targetDay || !Number.isSafeInteger(d.note.version) ||
                (op === 'save' && (d.note.version !== targetDraft.baseVersion + 1 ||
                    d.note.title !== String(fields.title ?? '').trim() || d.note.body !== String(fields.body ?? '').trim()))) {
                throw Error('手记保存结果无效，请刷新核对。');
            }
            if (reading.value) reading.accept({ ...reading.value, note: readingNote(d.note) }, { persist: currentDate.current === targetDay });
            if (Array.isArray(d.note.history)) versions.accept({ day: targetDay, note: d.note }, { persist: false });
            if (mountedRef.current) finishEditor(d.note.version);
            notify(op === 'request' ? '已加入下一次 03:00 生成队列' : labelText('私人手记已保存'));
        } catch (e) {
            if (!mountedRef.current) return;
            const uncertain = e instanceof TypeError || e instanceof SyntaxError || (e instanceof DOMException && e.name === 'AbortError');
            notify(uncertain
                ? (op === 'save' ? '未能确认保存结果。输入已保留，请联网后刷新核对。' : '未能确认操作结果，请联网后刷新核对。')
                : (e as Error).message);
        } finally {
            window.clearTimeout(timer);
            if (actionControllerRef.current === controller) actionControllerRef.current = null;
            savingRef.current = false;
            if (mountedRef.current) setSaving(false);
        }
    }

    function reloadDraft() {
        if (!window.confirm('放弃此日期尚未保存的草稿，并载入当前版本？')) return;
        clearDraft(date);
        updateDraft(createEditorDraft(note, ++editorSession.current));
    }

    function edit(event: React.MouseEvent) {
        const saved = draftsRef.current.get(date) ?? savedDraftForDate;
        if (date > today || (!saved && !reading.verified)) return;
        const next = saved ?? createEditorDraft(note, ++editorSession.current);
        if (saved) draftsRef.current.set(date, saved);
        editorSession.current = next.session;
        updateDraft(next);
        if (event.detail === 0) focusEditor.current = { day: date, target: 'title' };
        setEditing(true);
        setHistory(false);
    }

    const canSave = !saving && reading.verified && draftAvailable && date <= today && !!draft.title.trim() && !!draft.body.trim();
    const versionConflict = reading.verified && (note?.version || 0) !== draft.baseVersion;
    const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            if (canSave) void action('save', { title: draft.title, body: draft.body });
        }
    };

    const compared = candidatePreview ? comparedNote?.candidate : comparedNote?.history.find(r => r.version === historyVersion);

    return (
        <Card id="selected-note" tabIndex={-1} aria-label={labelText('所选日期手记')} className="panel note-panel">
            <div className="note-panel-top">
                <div><BookOpen size={15} /><span>{labelText('每日手记')}</span></div>
                {filterCount > 0 && <span className="all-day-label">{labelText('全天手记')}</span>}
            </div>
            {reading.failed && <Alert className="error-banner">{labelText('手记更新失败')}<JournalButton onClick={onRetryOverview}>{labelText('重试')}</JournalButton></Alert>}
            {!editing && !reading.value && draftAvailable && <JournalButton data-edit-note="" onClick={edit}>{labelText('恢复草稿')}</JournalButton>}
            {editing ? (
                <div className="note-editor" onKeyDown={handleEditorKeyDown}>
                    <p role="status">
                        {storageFailed ? '浏览器未能暂存草稿，请在离开前保存或复制。' : '草稿保存在当前标签页，刷新或切换日期后可恢复。'}
                        {!reading.verified && ' 联网核对当前版本后即可保存。'}
                        {versionConflict && ' 已有新版本；保存将检查冲突，请先保留文字并比较历史。'}
                    </p>
                    <label>{labelText('标题')}<Input aria-label={labelText('日记标题')} maxLength={100} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder={labelText('给今天起个标题')} /></label>
                    <label>{labelText('正文')}<Textarea aria-label={labelText('日记正文')} maxLength={6000} rows={9} value={draft.body} onChange={e => setDraft({ ...draft, body: e.target.value })} placeholder="今天和 Codex 一起做了什么？" /></label>
                    <div className="note-editor-meta">
                        <JournalButton className="text-button" disabled={saving || !reading.verified} onClick={reloadDraft}>{labelText('放弃草稿，载入当前版本')}</JournalButton>
                        {versionConflict && <JournalButton className="text-button" disabled={saving} onClick={e => { reviewOpener.current = e.currentTarget; setHistoryVersion(null); setHistory(true); setCandidatePreview(false); }}>{labelText('比较历史')}</JournalButton>}
                    </div>
                    <div className="note-editor-foot">
                        <small>{draft.title.length}/100 字标题 · {draft.body.length}/6000 字正文</small>
                        <small className="editor-shortcut-hint">{labelText('Ctrl/⌘+S 保存')}</small>
                    </div>
                    <div className="editor-buttons">
                        <JournalButton className="button" onClick={() => { focusEditor.current = { day: date, target: 'opener' }; setEditing(false); }}>{labelText('保留草稿并关闭')}</JournalButton>
                        <JournalButton className="button primary" disabled={!canSave} onClick={() => action('save', { title: draft.title, body: draft.body })}>
                            {saving ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />}保存日记
                        </JournalButton>
                    </div>
                </div>
            ) : !reading.value ? (reading.loading ? <NoteLoading /> : null) : note?.body ? (
                <>
                    <span className={'note-source ' + (note.source === 'manual' ? 'manual' : '')}>
                        {note.source === 'manual' ? <Edit3 size={11} /> : <Sparkles size={11} />} {note.source === 'manual' ? labelText('已手动修改') : labelText('AI 生成')}<span>· 全天日记</span>
                    </span>
                    <div className="note-body panel-reveal" key={date} tabIndex={0} role="region" aria-label="手记正文">
                        <h3 className="note-title">{note.title}</h3>
                        {note.body.split('\n').filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}
                    </div>
                    <div className="note-related">
                        <span>今天一起探索了</span>
                        {reading.value.projects.map(p => (
                            <JournalButton key={p} onClick={() => onSelectRelatedProject(projectOptions.find(x => x.name === p)?.id || p)}>
                                <Folder size={11} />{p}
                            </JournalButton>
                        ))}
                    </div>
                    <div className="note-meta"><Clock3 size={11} /> {time(note.at)} {note.source === 'manual' ? '修改' : '生成'} · v{note.version}</div>
                    <div className="note-actions">
                        <JournalButton disabled={date > today || (!draftAvailable && !reading.verified)} data-edit-note="" onClick={edit}><Edit3 size={13} />{draftAvailable ? labelText('恢复草稿') : labelText('编辑')}</JournalButton>
                        <JournalButton onClick={e => { reviewOpener.current = e.currentTarget; setHistoryVersion(null); setHistory(true); setCandidatePreview(false); }}><History size={13} />历史</JournalButton>
                        <JournalButton disabled={saving || !!note.requested || !scheduleEnabled} onClick={() => action('request')} title={!scheduleEnabled ? '启用定时生成后可用' : ''}><RefreshCw size={12} />{note.requested ? '等待生成' : '重写'}</JournalButton>
                    </div>
                </>
            ) : (
                <div className="empty-note">
                    <span className="empty-note-icon"><Sparkles size={25} /></span>
                    <h3>{reading.value.hasActivity ? '今天的故事，正在酝酿' : '留一页，给今天的探索'}</h3>
                    <p>{scheduleEnabled ? 'AI 将在每天 03:00，整理前一天的任务与灵感。' : '同步任务后，可以先写下自己的记录。'}</p>
                    <JournalButton className="button" disabled={date > today || (!draftAvailable && !reading.verified)} data-edit-note="" onClick={edit}><Edit3 size={13} />{draftAvailable ? labelText('恢复草稿') : '写一篇手记'}</JournalButton>
                    {reading.value.hasActivity && scheduleEnabled && <JournalButton className="text-button" disabled={saving || !!note?.requested} onClick={() => action('request')}>{note?.requested ? '已加入下次生成队列' : '加入 AI 生成队列'}</JournalButton>}
                </div>
            )}
            {note?.hasCandidate && <JournalButton className="button" onClick={e => { reviewOpener.current = e.currentTarget; setCandidatePreview(true); setHistory(false); }}><Sparkles size={14} />查看 AI 候选稿并比较</JournalButton>}
            <Dialog open={history || candidatePreview} onOpenChange={open => { if (!open && !saving) { setHistory(false); setCandidatePreview(false); } }}>
                <DialogContent className="note-compare-dialog" showCloseButton={!saving} onEscapeKeyDown={e => { if (saving) e.preventDefault(); }} onInteractOutside={e => { if (saving) e.preventDefault(); }} onCloseAutoFocus={e => { e.preventDefault(); if (reviewOpener.current?.isConnected) reviewOpener.current.focus({ preventScroll: true }); else document.getElementById('selected-note')?.focus({ preventScroll: true }); }}>
                    <DialogHeader>
                        <DialogTitle>{candidatePreview ? 'AI 候选稿比较' : '手记历史与恢复'} · {date}</DialogTitle>
                        <DialogDescription>{candidatePreview ? '关闭可稍后处理；采用候选稿会形成新版本，并保留当前版本。' : '选择历史版本查看内容；恢复会形成新版本，已有历史仍保留。'}</DialogDescription>
                    </DialogHeader>
                    <div className="note-compare-scroll" tabIndex={0} role="region" aria-label="手记版本比较">
                        {versions.failed && <Alert className="error-banner">手记版本加载失败<JournalButton onClick={onRetryOverview}>{labelText('重试')}</JournalButton></Alert>}
                        {versions.loading && !versions.verified && <NoteLoading />}
                        {history && versions.verified && (
                            <div className="history-list">
                                {comparedNote?.history.length ? comparedNote.history.slice().reverse().map(r => (
                                    <div key={r.version}>
                                        <span><b>v{r.version}</b> {r.title}<small>{r.source === 'manual' ? '手动修改' : 'AI 原稿'} · {safeDayKey(r.at)}</small></span>
                                        <JournalButton className="text-button" aria-pressed={historyVersion === r.version} onClick={() => setHistoryVersion(r.version)}>查看 / 比较</JournalButton>
                                    </div>
                                )) : <p>还没有历史版本。</p>}
                            </div>
                        )}
                        {compared && (
                            <div className="note-compare-grid">
                                <section className="note-compare-card" aria-label="当前手记"><h3>当前版本 v{comparedNote?.version}</h3><h4>{comparedNote?.title}</h4><p>{comparedNote?.body}</p></section>
                                <section className="note-compare-card" aria-label="所选版本"><h3>{candidatePreview ? 'AI 候选稿' : `历史版本 v${historyVersion}`}</h3><h4>{compared.title}</h4><p>{compared.body}</p></section>
                            </div>
                        )}
                    </div>
                    <div className="editor-buttons">
                        <JournalButton className="button" disabled={saving} onClick={() => { setHistory(false); setCandidatePreview(false); }}>{candidatePreview ? '稍后处理' : '关闭历史'}</JournalButton>
                        {candidatePreview
                            ? <JournalButton className="button primary" disabled={saving || !versions.verified || !comparedNote?.candidate} onClick={() => action('candidate')}>采用候选稿，形成新版本</JournalButton>
                            : historyVersion !== null && <JournalButton className="button primary" disabled={saving || !versions.verified} onClick={() => action('restore', { target: historyVersion })}>恢复所选内容，形成新版本</JournalButton>}
                    </div>
                </DialogContent>
            </Dialog>
        </Card>
    );
});

export default function Journal({
    initialLocation,
    initialDay,
    initialPanels,
    initialReading,
    initialHome = null,
    initialWorkspace = null,
    initialOverview = null,
    initialOverviewStale = false,
    initialBilling = null,
    initialUsage = null,
    initialUsageFee = null,
    initialUsageFeeNeedsRefresh = false,
}: {
    initialReading: ReadingDay | null;
    initialHome?: HomeMetadata | null;
    initialWorkspace?: WorkspaceMetadata | null;
    initialOverview?: OverviewData | null;
    initialOverviewStale?: boolean;
    initialBilling?:BillingReport|null;
    initialUsage?:Awaited<ReturnType<typeof usageReport>>|null;
    initialUsageFee?:FeeTotal|null;
    initialUsageFeeNeedsRefresh?:boolean;
    initialPanels: {
        billing?: typeof import('./billing-panel').BillingPanel;
        projects?: typeof import('./workspace-panels').ProjectsPanel;
        usage?: typeof import('./workspace-panels').UsagePanel;
        settings?: typeof import('./workspace-panels').PublicPanel;
    };
    initialDay: string;
    initialLocation: JournalLocation;
}) {
    const hydrated = useHydrated();
    useEffect(markJournalHydrated, []);
    const [panels,setPanels] = useState(initialPanels);
    const {billing:BillingPanel, projects:ProjectsPanel, usage:UsagePanel, settings:PublicPanel} = panels;
    const [failedPanel,setFailedPanel] = useState('');
    const [panelAttempt,setPanelAttempt] = useState(0);

    // The first browser render must agree with the server even across midnight.
    const [clientDay, setToday] = useState(() => dayKey());
    const today = hydrated ? clientDay : initialDay;
    const [overviewScope, setOverviewScope] = useState<Pick<ReportFilters,'source'|'project'|'model'> | null>(null);
    const [expandFilters, setExpandFilters] = useState(false);
    const [usageFilters, setUsageFilters] = useState<ReportFilters | null>(null);
    const [priceSettings, setPriceSettings] = useState(false);
    const [billingScope, setBillingScope] = useState<ReportFilters | null>(null);
    const [billingFilters, setBillingFilters] = useState<ReportFilters | null>(null);
    const [exporting, setExporting] = useState<'usage' | 'billing' | null>(null);
    const exportingRef = useRef(false);

    async function exportReport(kind: 'usage' | 'billing') {
        if (exportingRef.current) return;
        const saved = kind === 'usage' ? usageFilters ?? readTabCache('codex-journal:private-usage-filters:v1', validPrivateUsageFilters) : billingFilters ?? usageFilters;
        const { source: fSource, from, to, project: fProject, model: fModel } = resolveUsageRange(saved ?? DEFAULT_REPORT_FILTERS,dayKey());
        if (from && to && from > to) { notify.error('开始日期不能晚于结束日期'); return; }
        exportingRef.current = true;
        setExporting(kind);
        try {
            await downloadReport(kind, { source: fSource, from, to, project: fProject, model: fModel });
            notify(kind === 'usage' ? '用量报告已开始下载' : '费用明细已开始下载');
        }
        catch (error) { notify.error((error as Error).message); }
        finally {
            exportingRef.current = false;
            setExporting(null);
        }
    }

    const [date, setDate] = useState(initialLocation.date);
    const [view, setView] = useState<'month' | 'week' | 'day'>(initialLocation.view);
    const [activityExtent, setActivityExtent] = useState<ActivityExtent>('all');
    const [page, setPageState] = useState(initialLocation.page);
    const onHome = page === 'journal';
    // Keep direct-entry SSR components intact. Resolve the requested chunk
    // alongside its fetch instead of waiting for a Suspense fallback to expire.
    useEffect(() => {
        if (page === 'settings' && priceSettings && !panels.billing) {
            let current = true;
            import('./billing-panel').then(m => {
                if (current) setPanels(previous => ({ billing: m.BillingPanel, ...previous }));
            }).catch(() => { if (current) setFailedPanel('settings'); });
            return () => { current = false; };
        }
        if (page === 'journal' || panels[page as keyof typeof panels]) return;
        let current=true;
        const load = page === 'billing'
            ? import('./billing-panel').then(m=>({billing:m.BillingPanel}))
            : import('./workspace-panels').then(m=>({usage:m.UsagePanel,projects:m.ProjectsPanel,settings:m.PublicPanel}));
        load.then(loaded=>{
            if (current) setPanels(previous=>({...loaded,...previous}));
        }).catch(()=>{ if(current) setFailedPanel(page); });
        return ()=>{ current=false; };
    }, [page,priceSettings,panels,panelAttempt]);
    const visitedPages = useRef(new Set<string>([initialLocation.page]));
    const setPage = useCallback((value: string) => {
        setToday(dayKey());
        visitedPages.current.add(value);
        setPageState(value);
    }, []);

    useEffect(() => {
        const restore = () => {
            const next = journalLocation(new URLSearchParams(location.search), dayKey(), PAGES, {public:'settings'});
            syncJournalAddress(next, true);
            setPage(next.page);
            setDate(next.date);
            setView(next.view);
        };
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [setPage]);

    const urlSyncedRef = useRef(false);
    useEffect(() => {
        syncJournalAddress({page, date, view}, !urlSyncedRef.current);
        urlSyncedRef.current = true;
    }, [page, date, view]);

    const [project, setProject] = useState('all');
    const [model, setModel] = useState('all');
    const [source, setSource] = useState('all');
    const [editing, setEditing] = useState(false);

    const currentDate = useRef(date);
    useEffect(() => { currentDate.current = date; }, [date]);

    const drafts = useRef(new Map<string, EditorDraft>());
    const volatileDrafts = useRef(new Set<string>());
    const backupControllerRef = useRef<AbortController | null>(null);
    useEffect(() => () => { backupControllerRef.current?.abort(); }, []);

    const lastReportTabRef = useRef<'usage' | 'billing' | null>(
        initialLocation.page === 'usage' || initialLocation.page === 'billing' ? initialLocation.page : null,
    );
    const usageFiltersRef = useRef(usageFilters);
    const viewRef = useRef(view);
    useEffect(() => { usageFiltersRef.current = usageFilters; viewRef.current = view; }, [usageFilters, view]);

    const prefetchMap = useRef(new Map<string, PrefetchEntry>());
    const clearPrefetch = useCallback((pricesOnly = false) => {
        for (const [path, entry] of prefetchMap.current) {
            if (pricesOnly && !path.startsWith('/api/billing?') && !path.startsWith('/api/overview?')) continue;
            prefetchMap.current.delete(path);
            entry.controller.abort();
        }
    }, []);
    useEffect(() => () => clearPrefetch(), [clearPrefetch]);

    const prefetchUrl = useCallback((path: string, billingQuery?: string) => {
        const now = Date.now();
        const cache = prefetchMap.current;
        for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
        if (cache.has(path)) return;
        const controller = new AbortController();
        const promise = fetchJson<unknown>(path, controller.signal);
        // Share a slow request until it settles. The freshness window starts
        // when a response arrives, never halfway through its download.
        const entry: PrefetchEntry = { promise, controller, expiresAt: Infinity, retain: !!billingQuery, consumed: false };
        cache.set(path, entry);
        promise.then(value => {
            if (cache.get(path) !== entry) return;
            entry.expiresAt = Date.now() + (billingQuery ? 30_000 : PREFETCH_TTL_MS);
            if (entry.consumed && !entry.retain) cache.delete(path);
            if (billingQuery && validBillingReport(value)) writeUsageCache(billingCacheScope, billingQuery, value);
        }).catch(() => {
            if (cache.get(path) === entry) cache.delete(path);
        });
    }, []);

    const prefetchFetch = useCallback<PrefetchFetch>(async <T,>(path: string, signal?: AbortSignal): Promise<T> => {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const cache = prefetchMap.current;
        const entry = cache.get(path);
        if (entry && entry.expiresAt > Date.now()) {
            entry.consumed = true;
            if (!entry.retain && Number.isFinite(entry.expiresAt)) cache.delete(path);
            try {
                if (!signal) return await (entry.promise as Promise<T>);
                return await new Promise<T>((resolve, reject) => {
                    const onAbort = () => reject(new DOMException('Cancelled', 'AbortError'));
                    signal.addEventListener('abort', onAbort, { once: true });
                    (entry.promise as Promise<T>).then(
                        val => { signal.removeEventListener('abort', onAbort); resolve(val); },
                        err => { signal.removeEventListener('abort', onAbort); reject(err); },
                    );
                });
            } catch (error) {
                // Only an active reader can retry a failed speculative request.
                if (signal?.aborted || entry.controller.signal.aborted) throw error;
                if (cache.get(path) === entry) cache.delete(path);
                return fetchJson<T>(path, signal);
            }
        }
        if (entry) cache.delete(path);
        return fetchJson<T>(path, signal);
    }, []);

    const initialDatasetPath = initialLocation.page === 'journal'
        ? '/api/data?scope=home'
        : '/api/data?scope=workspace';
    const initialSeedData = useMemo<HomeMetadata | null>(() => {
        if (initialLocation.page === 'journal') return initialHome ? { ...empty(), ...initialHome } : null;
        return initialWorkspace ? { ...empty(), ...initialWorkspace } : null;
    }, [initialHome, initialWorkspace, initialLocation.page]);

    const [datasetState, setDatasetState] = useState<{ path: string; data: HomeMetadata } | null>(
        () => initialSeedData ? { path: initialDatasetPath, data: initialSeedData } : null,
    );
    const [datasetRevision, setDatasetRevision] = useState(0);
    const [datasetSettledKey, setDatasetSettledKey] = useState(() => initialSeedData ? `${initialDatasetPath}#0` : '');
    const [datasetErrorState, setDatasetErrorState] = useState<{ key: string; message: string } | null>(null);
    const [overviewRevision, setOverviewRevision] = useState(0);

    const useHomeMetadata = onHome || datasetState?.path === '/api/data?scope=home';
    const dataPath = useHomeMetadata ? '/api/data?scope=home' : '/api/data?scope=workspace';
    const cacheKey = useHomeMetadata ? 'codex-journal:private-home:v1' : 'codex-journal:private-workspace:v2';
    const datasetRequestKey = `${dataPath}#${datasetRevision}`;

    const cachedDataset = useMemo(
        () => (hydrated ? readTabCache(cacheKey, validMetadata) : null),
        [hydrated, cacheKey],
    );
    const data = datasetState?.path === dataPath ? datasetState.data : cachedDataset ?? datasetState?.data ?? empty();
    const [backupYear,setBackupYear]=useState('');
    const backupYears=useMemo(()=>[...new Set([...data.years,Number(date.slice(0,4))])].sort((a,b)=>b-a),[data.years,date]);
    const year=backupYears.includes(Number(backupYear))?Number(backupYear):Number(date.slice(0,4));
    const hasLoaded = datasetState?.path === dataPath;
    const hasCachedData = !!cachedDataset || !!datasetState;
    const error = datasetErrorState?.key === datasetRequestKey ? datasetErrorState.message : '';
    const loading = datasetSettledKey !== datasetRequestKey;
    const pendingDataset = !hasLoaded && !hasCachedData && !error;

    const fetchedDatasetRef = useRef<string | null>(initialSeedData ? `${initialDatasetPath}#0` : null);
    const datasetPathRef = useRef(datasetState?.path ?? '');
    useEffect(() => { datasetPathRef.current = datasetState?.path ?? ''; }, [datasetState?.path]);

    useEffect(() => {
        if (initialSeedData && datasetRevision === 0 && dataPath === initialDatasetPath) {
            writeTabCache(cacheKey, initialSeedData);
            return;
        }
        if (fetchedDatasetRef.current === datasetRequestKey) return;
        let active = true;
        const controller = new AbortController();
        const promise = prefetchFetch<Partial<HomeMetadata>>(dataPath, controller.signal);
        promise.then(result => {
            if (!active) return;
            if (!Array.isArray(result?.devices) || !Array.isArray(result?.projects)) throw Error('同步数据格式无效，请重试。');
            const next: HomeMetadata = { ...empty(), ...result };
            if (!validMetadata(next)) throw Error('同步数据格式无效，请重试。');
            fetchedDatasetRef.current = datasetRequestKey;
            setDatasetState({ path: dataPath, data: next });
            setDatasetErrorState(null);
            setDatasetSettledKey(datasetRequestKey);
            writeTabCache(cacheKey, next);
        }).catch(e => {
            if (!active || controller.signal.aborted) return;
            setDatasetErrorState({ key: datasetRequestKey, message: (e as Error).message });
            setDatasetSettledKey(datasetRequestKey);
        });
        return () => { active = false; controller.abort(); };
    }, [dataPath, cacheKey, datasetRevision, datasetRequestKey, initialSeedData, initialDatasetPath, prefetchFetch]);

    const refresh = useJournalRefresh(() => {
        setToday(dayKey());
        clearPrefetch();
        setOverviewRevision(n => n + 1);
        setDatasetRevision(n => n + 1);
    }, !editing);
    const projectsChanged = useCallback((updated?: HomeMetadata['projects'][number]) => {
        if (updated) setDatasetState(previous => previous && ({
            ...previous, data: {...previous.data, projects: previous.data.projects.map(p => p.id === updated.id ? updated : p)},
        }));
        refresh();
    }, [refresh]);

    useEffect(() => {
        const warn = (e: BeforeUnloadEvent) => {
            if (volatileDrafts.current.size) { e.preventDefault(); e.returnValue = ''; }
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, []);

    const projectOptions = data.projects;
    const models = data.models;
    const synced = useMemo(() => data.devices.map(d => d.synced_at).sort().at(-1) || '', [data.devices]);
    const coverage = useMemo(
        () => data.coverage ?? data.devices.map(d => ({ start: d.coverage_start, end: d.coverage_end })),
        [data.coverage, data.devices],
    );
    const recentProjects = useMemo(
        () => projectOptions.slice().sort((a, b) => (b.last_active || '').localeCompare(a.last_active || '')).slice(0, 5),
        [projectOptions],
    );

    const overviewQuery = useMemo(() => {
        const params = new URLSearchParams({ source });
        if (project !== 'all') params.set('project', project);
        if (model !== 'all') params.set('model', model);
        return params.toString();
    }, [source, project, model]);

    const [defaultOverview, setDefaultOverview] = useState(initialOverview);
    const [filteredOverview, setFilteredOverview] = useState<CachedOverview | null>(null);
    const [overviewErrorState, setOverviewErrorState] = useState<{ key: string; message: string } | null>(null);
    const [priceRevision, setPriceRevision] = useState(0);
    const onPricesChanged = useCallback(() => {
        // Invalidate only price-dependent data. Keep the journal, activity
        // counts and usage pages in place while the new totals load.
        clearPrefetch(true);
        clearUsageCache(billingCacheScope);
        clearUsageCache('private-usage-fee');
        clearTabCache('codex-journal:private-overview:v1');
        setDefaultOverview(prev => prev && { ...prev, fee: undefined });
        setFilteredOverview(prev => prev && { ...prev, data: { ...prev.data, fee: undefined } });
        setPriceRevision(n => n + 1);
    }, [clearPrefetch]);
    const overviewRequestKey = `${overviewQuery}#${overviewRevision + priceRevision}`;
    const fetchedOverviewRef = useRef<string | null>(initialOverview && !initialOverviewStale ? 'source=all#0' : null);
    const overviewQueryRef = useRef(overviewQuery);
    const overviewRevisionRef = useRef(overviewRevision);
    useEffect(() => {
        overviewQueryRef.current = overviewQuery;
        overviewRevisionRef.current = overviewRevision;
    }, [overviewQuery, overviewRevision]);

    const cachedOverview = useMemo(() => {
        if (!hydrated || priceRevision > 0) return null;
        const cached = readTabCache('codex-journal:private-overview:v1', validOverviewCache);
        return cached?.query === overviewQuery ? cached.data : null;
    }, [hydrated, overviewQuery, priceRevision]);

    // Seed once. Returning from a filter must never overwrite a newer response with SSR data.
    useEffect(() => {
        if (initialOverview) writeTabCache('codex-journal:private-overview:v1', { query: 'source=all', data: initialOverview });
    }, [initialOverview]);

    useEffect(() => {
        if (page !== 'journal') return;
        if (fetchedOverviewRef.current === overviewRequestKey) return;
        let active = true;
        const controller = new AbortController();
        const fresh = initialOverviewStale && overviewQuery === 'source=all' && overviewRevision === 0;
        const path = '/api/overview?' + overviewQuery;
        const promise = !fresh
            ? prefetchFetch<OverviewData>(path, controller.signal)
            : fetchJson<OverviewData>(path, controller.signal);
        promise.then(value => {
            if (!active) return;
            if (!validOverview(value)) throw Error('统计数据格式无效');
            fetchedOverviewRef.current = overviewRequestKey;
            if (overviewQuery === 'source=all') setDefaultOverview(value);
            else setFilteredOverview({ query: overviewQuery, data: value });
            setOverviewErrorState(null);
            writeTabCache('codex-journal:private-overview:v1', { query: overviewQuery, data: value });
        }).catch(() => {
            if (!active || controller.signal.aborted) return;
            setOverviewErrorState({ key: overviewRequestKey, message: '统计总览暂时无法加载，请刷新重试。' });
        });
        return () => { active = false; controller.abort(); };
    }, [overviewQuery, overviewRevision, overviewRequestKey, page, initialOverviewStale, prefetchFetch]);

    const selectedOverview = overviewQuery === 'source=all'
        ? defaultOverview ?? cachedOverview
        : filteredOverview?.query === overviewQuery ? filteredOverview.data : cachedOverview;
    const overviewError = overviewErrorState?.key === overviewRequestKey ? overviewErrorState.message : '';
    const overviewCovered = !!selectedOverview?.hasRecords && !!selectedOverview.fee;

    useEffect(()=>{
        if(!onHome)return;
        let idle:number|undefined;
        const loadPanelChunks=()=>{
            void import('./billing-panel').catch(()=>{});
            void import('./workspace-panels').catch(()=>{});
        };
        const timer=window.setTimeout(()=>{
            if(window.requestIdleCallback)idle=window.requestIdleCallback(loadPanelChunks,{timeout:3000});
            else loadPanelChunks();
        },1500);
        return ()=>{
            window.clearTimeout(timer);
            if(idle!==undefined)window.cancelIdleCallback(idle);
        };
    },[onHome]);

    const warmPanel = useCallback((targetPage: string) => {
        if (targetPage === 'billing') {
            void import('./billing-panel').catch(() => {});
            if (!visitedPages.current.has('billing')) {
                const {source,from,to,project,model}=usageFilters ?? DEFAULT_REPORT_FILTERS;
                const query=new URLSearchParams({source,from,to,project,model,offset:'0'}).toString();
                prefetchUrl('/api/billing?'+query,query);
            }
        } else if (targetPage === 'usage') {
            void import('./workspace-panels').catch(() => {});
            if (!visitedPages.current.has('usage')) {
                const stored = readTabCache('codex-journal:private-usage-filters:v1', validPrivateUsageFilters);
                const businessDay = dayKey();
                const saved = stored && resolveUsageRange(stored, businessDay);
                const sourceVal = saved?.source ?? 'all';
                const fromVal = saved?.from ?? '';
                const toVal = saved?.to ?? '';
                if (!(fromVal && toVal && fromVal > toVal)) {
                    const filterQuery = new URLSearchParams({
                        source: sourceVal,
                        ...(fromVal ? { from: fromVal } : {}),
                        to: toVal || businessDay,
                        ...(saved?.project ? { project: saved.project } : {}),
                        ...(saved?.model ? { model: saved.model } : {}),
                    }).toString();
                    prefetchUrl('/api/usage?view=report&' + filterQuery + '&offset=' + (saved?.offset ?? 0));
                    prefetchUrl('/api/overview?view=fee&' + filterQuery);
                }
            }
        } else if (targetPage === 'settings') {
            void import('./workspace-panels').catch(() => {});
            if (!visitedPages.current.has('settings')) {
                prefetchUrl('/api/publications');
            }
        } else if (targetPage === 'projects') {
            void import('./workspace-panels').catch(() => {});
        } else if (targetPage === 'journal') {
            if (!visitedPages.current.has('journal')) {
                if (datasetPathRef.current !== '/api/data?scope=home') {
                    prefetchUrl('/api/data?scope=home');
                }
                if (fetchedOverviewRef.current !== `${overviewQueryRef.current}#${overviewRevisionRef.current}`) {
                    prefetchUrl('/api/overview?' + overviewQueryRef.current);
                }
                void prefetchReadingDay(currentDate.current, 'codex-journal:private-reading:v1', validReadingDay, undefined, overviewRevisionRef.current);
            }
        }
    }, [prefetchUrl,usageFilters]);

    // Refreshing a report must not keep refetching neighbours indefinitely.
    const lastNeighbourDay = useRef(initialLocation.date);
    const prefetchDay = useCallback((targetDay: string) => {
        if (!targetDay || !DAY_RE.test(targetDay) || targetDay > today || targetDay === currentDate.current) return;
        void prefetchReadingDay(targetDay, 'codex-journal:private-reading:v1', validReadingDay, undefined, overviewRevisionRef.current);
    }, [today]);

    const overviewDays = selectedOverview?.days;
    const selectedSummary = useMemo(() => overviewDays?.find(d => d.day === date), [overviewDays,date]);
    const activeDays = useMemo(() => (overviewDays ?? [])
        .filter(d => d.tokens > 0 && d.day <= today)
        .map(d => d.day)
        .sort(), [overviewDays, today]);
    useEffect(() => {
        if (!onHome || lastNeighbourDay.current === date || !activeDays.length) return;
        // Read the selected day immediately. Speculate on neighbours only
        // after a rapid series of clicks, pans or key presses has settled.
        const timer = window.setTimeout(() => {
            if (currentDate.current !== date || lastNeighbourDay.current === date) return;
            lastNeighbourDay.current = date;
            if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
            let lo = 0, hi = activeDays.length;
            while (lo < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (activeDays[mid] < date) lo = mid + 1;
                else hi = mid;
            }
            const prev = activeDays[lo - 1];
            const next = activeDays[activeDays[lo] === date ? lo + 1 : lo];
            if (prev) prefetchDay(prev);
            if (next) prefetchDay(next);
        }, 180);
        return () => window.clearTimeout(timer);
    }, [onHome, date, activeDays, overviewRevision, prefetchDay]);

    const viewingCurrentYear = date.slice(0, 4) === today.slice(0, 4);
    const changeActivityExtent = useCallback((value: ActivityExtent) => {
        setActivityExtent(value);
        if (value === 'year' && currentDate.current.slice(0, 4) !== today.slice(0, 4)) setDate(today);
    }, [today]);
    const jumpToActivityYear = useCallback((value: number) => {
        const lastDay = activeDays.findLast(day => day.startsWith(value + '-'));
        setDate(value === Number(today.slice(0, 4)) ? today : lastDay ?? `${value}-12-31`);
        setActivityExtent('all');
    }, [today,activeDays]);
    const choose = useCallback((d: string, detail = false) => {
        setDate(d);
        if (detail) setView('day');
    }, []);
    const handleActivitySelect = useCallback((d: string) => choose(d, true), [choose]);
    const inspectOverview = useCallback((day:string) => {
        setOverviewScope({source, project:project === 'all' ? '' : project, model:model === 'all' ? '' : model});
        openUsageDay(day);
        setPage('usage');
    }, [source,project,model,setPage]);
    const handleOpenProject = useCallback((id: string) => {
        setProject(id);
        setPage('journal');
        setView('month');
    }, [setPage]);

    const handleSelectRelatedProject = useCallback((projectIdOrName: string) => {
        setProject(projectIdOrName);
        setView('day');
    }, []);
    const retryOverview = useCallback(() => setOverviewRevision(n => n + 1), []);

    const [backingUp, setBackingUp] = useState(false);
    async function exportBackup() {
        if (backingUp) return;
        backupControllerRef.current?.abort();
        const controller = new AbortController();
        backupControllerRef.current = controller;
        setBackingUp(true);
        try {
            const response = await fetch(journalDataPath(year, true), { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw Error('暂时无法加载年度备份，请重试');
            const annual = await response.json() as Dataset;
            if (controller.signal.aborted) return;
            const from = year + '-01-01', to = year + '-12-31';
            const inYear = (row: { day: string }) => row.day >= from && row.day <= to;
            const payload = { timezone: timeZone, exportedAt: new Date().toISOString(), scope: '年份完整备份（含私人正文和历史）', from, to, filters: null, events: annual.events.filter(inYear), notes: annual.notes.filter(inYear), devices: annual.devices, projects: annual.projects, coverage: annual.coverage };
            const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = `codex-journal-${year}-backup.json`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            notify('年度备份已开始下载');
        } catch (e) { if (!controller.signal.aborted) notify.error((e as Error).message); }
        finally {
            if (backupControllerRef.current === controller) backupControllerRef.current = null;
            if (!controller.signal.aborted) setBackingUp(false);
        }
    }

    const online = useJournalOnline();
    const theme = useJournalTheme();
    const refreshControls = useMemo(() => (
        <div className="topbar-right">
            <span role="status" className={'sync-status ' + (!online || error || !synced ? 'muted' : '')}>
                <i className="dot"/>
                {!online ? labelText('已离线 · 恢复后自动更新') : error
                    ? (hasLoaded || hasCachedData ? labelText('更新失败 · 显示上次数据') : labelText('加载失败'))
                    : synced
                        ? '已同步 · ' + safeFormatDate(shanghaiSyncFmt, synced)
                        : pendingDataset ? '—' : '等待首次同步'}
            </span>
            <div className="topbar-controls">
                <JournalButton className="icon-button" aria-label={labelText('刷新数据')} disabled={loading} onClick={refresh}>
                    <RefreshCw size={15} className={loading ? 'spin' : ''}/>
                </JournalButton>
                <ThemeToggle/>
            </div>
        </div>
    ), [synced, error, hasLoaded, hasCachedData, pendingDataset, loading, online, refresh]);

    const overviewAside = useMemo(() => (
        <FeeSummary total={selectedOverview?.fee ?? EMPTY_FEE} scope={labelText('费用估算')} covered={overviewCovered} compact/>
    ), [selectedOverview?.fee, overviewCovered]);

    const filterCount = [source,project,model].filter(v=>v !== 'all').length;
    const activityFilters = useMemo(() => (
        <div className="filters">
            <JournalSelect aria-label="筛选来源" value={source} onChange={e => setSource(e.target.value)}>
                {usageSources.map(value => <option key={value} value={value}>{usageSourceLabel(value)}</option>)}
            </JournalSelect>
            <JournalSelect value={project} aria-label="筛选项目" onChange={e => setProject(e.target.value)}>
                <option value="all">{labelText('所有项目')}</option>
                {projectOptions.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </JournalSelect>
            <JournalSelect value={model} aria-label="筛选模型" onChange={e => setModel(e.target.value)}>
                <option value="all">{labelText('所有模型')}</option>
                {models.map(m => <option key={m}>{m}</option>)}
            </JournalSelect>
        </div>
    ), [source, project, model, projectOptions, models]);

    const activityPoints = selectedOverview?.days ?? EMPTY_DAYS;
    const warmBillingPanel = useCallback(() => warmPanel('billing'), [warmPanel]);
    const goToBilling = useCallback(() => {
        setBillingScope(usageFiltersRef.current);
        syncJournalAddress({ page: 'billing', date: currentDate.current, view: viewRef.current }, false, { fromUsage: true });
        setPage('billing');
    }, [setPage]);
    const goToUsage = useCallback(() => {
        if (window.history.state?.fromUsage) window.history.back();
        else setPage('usage');
    }, [setPage]);
    const closePriceSettings = useCallback(() => setPriceSettings(false), []);
    const toggleExpandFilters = useCallback(() => setExpandFilters(v => !v), []);
    const clearOverviewFilters = useCallback(() => {
        setSource('all');
        setProject('all');
        setModel('all');
    }, []);
    const overviewHeadingActions = useMemo(() => (
        <>
            <div className="overview-filters" role="group" aria-label="统计筛选" data-expanded={expandFilters}>
                <JournalButton className="filter-toggle" aria-expanded={expandFilters} onClick={toggleExpandFilters}>
                    <SlidersHorizontal size={15}/>筛选{filterCount ? ' · '+filterCount : ''}
                </JournalButton>
                {activityFilters}
                {filterCount>0 && <JournalButton className="clear-filters" onClick={clearOverviewFilters}>{labelText('重置')}</JournalButton>}
            </div>
            {refreshControls}
        </>
    ), [expandFilters, toggleExpandFilters, filterCount, activityFilters, clearOverviewFilters, refreshControls]);
    const usageActions = useMemo(() => (
        <>
            <ReportNav current="usage" active={page === 'usage'} lastTabRef={lastReportTabRef} onWarmBilling={warmBillingPanel} onBilling={goToBilling} />
            {refreshControls}
        </>
    ), [page, warmBillingPanel, goToBilling, refreshControls]);
    const billingActions = useMemo(() => (
        <>
            <ReportNav current="billing" active={page === 'billing'} lastTabRef={lastReportTabRef} onUsage={goToUsage} />
            {refreshControls}
        </>
    ), [page, goToUsage, refreshControls]);
    const overviewScopeKey = useMemo(() => JSON.stringify(overviewScope), [overviewScope]);
    const billingScopeKey = useMemo(() => JSON.stringify(billingScope), [billingScope]);

    return <FirstJournalDay.Provider value={coverage.reduce((day,r)=>r.start<day?r.start:day,date)}><div className={"app-shell " + (page === 'journal' ? 'journal-screen' : (page === 'usage' || page === 'billing') ? 'usage-screen' : page === 'projects' ? 'catalog-screen' : '')}><ScrollbarVisibility/><a className="skip-link" href="#main-content">{labelText('跳到主要内容')}</a><nav className="mobile-nav" aria-label={labelText('主导航')}>{NAV_ITEMS.map(({ id, label, Icon }) => <JournalButton key={id} onPointerEnter={()=>warmPanel(id)} onFocus={()=>warmPanel(id)} onClick={() => { if (id === 'settings') setPriceSettings(false); warmPanel(id); setPage(id); }} aria-current={(page === id || (page === 'billing' && id === 'usage')) ? 'page' : undefined} className={(page === id || (page === 'billing' && id === 'usage')) ? 'active' : ''}><Icon size={17}/>{label}</JournalButton>)}</nav><aside className="sidebar">
  <Link href="/" prefetch={false} className="brand"><span className="brand-icon"><Command size={20}/></span><span>Codex<span className="brand-light"> 手账</span></span></Link>
  <div className="space-label">个人空间</div><nav aria-label={labelText('主导航')}>{NAV_ITEMS.map(({ id, label, Icon }) => <JournalButton key={id} onPointerEnter={()=>warmPanel(id)} onFocus={()=>warmPanel(id)} onClick={() => { if (id === 'settings') setPriceSettings(false); warmPanel(id); setPage(id); }} aria-current={(page === id || (page === 'billing' && id === 'usage')) ? 'page' : undefined} className={'nav-item ' + ((page === id || (page === 'billing' && id === 'usage')) ? 'active' : '')}><Icon size={17}/>{label}{(page === id || (page === 'billing' && id === 'usage')) && <span className="nav-dot"/>}</JournalButton>)}</nav>
  <div className="sidebar-projects" aria-busy={pendingDataset}><div className="space-label">最近的项目 <span>{pendingDataset?'—':String(projectOptions.length).padStart(2, '0')}</span></div>{recentProjects.map(p => <JournalButton key={p.id} title={p.name} className={'project-link ' + (project === p.id ? 'chosen' : '')} onClick={() => { handleOpenProject(p.id); }}><i className={'project-dot pd-' + p.color}/><span>{p.name}</span></JournalButton>)}{!pendingDataset && !projectOptions.length && <p className="sidebar-hint">同步后，项目会出现在这里。</p>}</div>
 </aside><div className="main-shell"><main id="main-content" tabIndex={-1}>
 {error && <Alert className="error-banner">{error}<JournalButton onClick={refresh}>{labelText('重试')}</JournalButton></Alert>}
 {failedPanel===page && !panels[page as keyof typeof panels] && <Alert className="error-banner">页面加载失败<JournalButton onClick={()=>{setFailedPanel('');setPanelAttempt(n=>n+1);}}>{labelText('重试')}</JournalButton></Alert>}
 <span className="sr-only" role="status">{loading ? labelText('正在加载记录') : ''}</span>
 {page === 'journal' && <><JournalPageHeading title={labelText('探索总览')} actions={overviewHeadingActions}/>
 {overviewError && <Alert className="error-banner">{overviewError}<JournalButton onClick={()=>setOverviewRevision(n=>n+1)}>重试统计</JournalButton></Alert>}
 <div className="overview-range"><OverviewStats loading={!selectedOverview&&!overviewError} tokens={selectedOverview?.tokens??0} activeDays={selectedOverview?.activeDays??0} tasks={selectedOverview?.tasks??'—'} projects={selectedOverview?.projects??'—'} tasksIncomplete={selectedOverview?.tasksIncomplete} projectsIncomplete={selectedOverview?.projectsIncomplete} isCovered={overviewCovered} approximate aside={overviewAside}/></div>
 <div className="home-dashboard private-dashboard"><ActivityPanel pending={!selectedOverview&&!overviewError} approximate trendPoints={activityPoints} points={activityPoints} coverage={coverage} years={data.years} today={today} selected={date} extent={viewingCurrentYear ? activityExtent : 'all'} onExtentChange={changeActivityExtent} onSelect={handleActivitySelect} onYear={jumpToActivityYear} onPrefetchDay={prefetchDay} dateLabel={labelText('阅读日期')} onInspect={inspectOverview} detailTarget="selected-note" detailLabel="阅读手记"/>
 <section className="journal-section">
 <div className="journal-columns journal-reading-layout">
 <NoteCard
  date={date}
  today={today}
  onHome={onHome}
  hydrated={hydrated}
  overviewRevision={overviewRevision}
  initialReading={initialReading}
  filterCount={filterCount}
  projectOptions={projectOptions}
  scheduleEnabled={!!data.schedule?.enabled}
  draftsRef={drafts}
  volatileDraftsRef={volatileDrafts}
  onEditingChange={setEditing}
  onRetryOverview={retryOverview}
  onSelectRelatedProject={handleSelectRelatedProject}
 />
 </div></section>
 <DailyModels day={date} summary={selectedSummary} pending={!selectedOverview && !overviewError} failed={!!overviewError}/>
 </div>
 {selectedOverview && !selectedOverview.hasRecords && !data.years.length && !data.devices.length && hasLoaded && <div className="onboarding-strip"><span className="onboarding-icon"><Terminal size={20}/></span><div><strong>你的第一格足迹，从连接 Codex 开始。</strong><p>自动同步本机任务和用量，让手账慢慢填满。</p></div><JournalButton className="button primary" onClick={() => setPage('settings')}>连接本机 <ArrowRight size={14}/></JournalButton></div>}
 </>}
 <RetainedPanel active={page === 'projects'}>{ProjectsPanel ? <ProjectsPanel pending={pendingDataset} actions={refreshControls} projects={projectOptions} onChanged={projectsChanged} onOpen={handleOpenProject}/> : <WorkspaceLoading title={labelText('项目总览')} actions={refreshControls} mode="catalog"/>}</RetainedPanel>
 <RetainedPanel active={page === 'usage'}>{UsagePanel ? <UsagePanel key={overviewScopeKey} initialDetailDay={initialLocation.detailDay} overviewScope={overviewScope} today={today} onFilters={setUsageFilters} priceRevision={priceRevision} actions={usageActions} refreshRevision={overviewRevision} projects={projectOptions} prefetchFetch={prefetchFetch} initialUsage={initialUsage} initialUsageFee={initialUsageFee} initialUsageFeeNeedsRefresh={initialUsageFeeNeedsRefresh} clientNavigation={initialLocation.page !== 'usage'}/> : <WorkspaceLoading title={labelText('用量与费用')} actions={refreshControls} mode="usage"/>}</RetainedPanel>
 <RetainedPanel active={page === 'billing'}>{BillingPanel ? <BillingPanel mode="report" key={billingScopeKey} scope={billingScope} today={today} onFilters={setBillingFilters} onPricesChanged={onPricesChanged} actions={billingActions} refreshRevision={overviewRevision} projects={projectOptions} prefetchFetch={prefetchFetch} initialBilling={initialBilling} clientNavigation={initialLocation.page !== 'billing'}/> : <WorkspaceLoading title={labelText('费用明细')} actions={refreshControls} mode="billing"/>}</RetainedPanel>
 <RetainedPanel active={page === 'settings'}>{priceSettings ? (BillingPanel ? <BillingPanel mode="settings" onBackToSettings={closePriceSettings} today={today} onPricesChanged={onPricesChanged} projects={projectOptions} refreshRevision={overviewRevision} actions={refreshControls}/> : <WorkspaceLoading title={labelText('价格与汇率')} actions={refreshControls} mode="billing"/>) : <><div className="mx-auto w-full max-w-[1120px] mb-[var(--overview-gap)]"><JournalPageHeading title={labelText('设置')} actions={refreshControls}/></div><div className="settings-stack">
 <Card className="panel settings-panel publication-settings">
   <div className="settings-title"><Globe size={18} aria-hidden="true"/><div><h2 id="publication-heading">{labelText('公开用量')}</h2><p>访客可查看每日用量、模型占比和预估费用，手记仅自己可见</p></div></div>
   {PublicPanel ? <PublicPanel clientNavigation={initialLocation.page !== 'settings'} refreshRevision={overviewRevision} prefetchFetch={prefetchFetch}/> : <div className="publication-controls" aria-busy="true">{labelText('正在读取同步设置…')}</div>}
 </Card>
 <Card className="panel settings-panel"><div className="settings-title"><Terminal size={18}/><div><h2>本机同步</h2><p>同步用量、任务标题和本机提取的简短工作摘要</p></div><Badge className={'status-chip ' + (data.devices.length ? 'ok' : '')}>{data.devices.length ? '已连接' : pendingDataset?'—':'待连接'}</Badge></div>{data.devices.map(d => <div className="device-row" key={d.id}><Monitor size={18}/><div><strong>{d.hostName||d.name}{d.client&&` · ${d.client}`}</strong><small>覆盖 {d.coverage_start} — {d.coverage_end}</small></div><div><span className="sync-status"><i className="dot"/>最后同步</span><small>{safeFormatDate(hkDateTimeFmt, d.synced_at)}</small></div></div>)}</Card>
 <Card className="panel settings-panel">
   <div className="settings-title"><Settings size={18}/><div><h2>{labelText('价格与汇率')}</h2><p>管理模型单价、生效日期和汇率</p></div></div>
   <Setting label="模型计价"><JournalButton className="button" onPointerEnter={()=>warmPanel('billing')} onFocus={()=>warmPanel('billing')} onClick={()=>{ warmPanel('billing'); setPriceSettings(true); }}>管理价格与汇率</JournalButton></Setting>
 </Card>
 <Card className="panel settings-panel"><div className="settings-title"><Download size={18}/><div><h2>导出与备份</h2><p>报告按所选范围导出，年度备份包含正文与历史</p></div></div><Setting label="用量报告"><JournalButton className="button" disabled={!!exporting} onClick={()=>exportReport('usage')}><Download size={13}/>{exporting==='usage'?labelText('正在导出…'):'导出用量报告'}</JournalButton></Setting><Setting label="费用报告"><JournalButton className="button" disabled={!!exporting} onClick={()=>exportReport('billing')}><Download size={13}/>{exporting==='billing'?labelText('正在导出…'):'导出费用明细'}</JournalButton></Setting><Setting label="私人备份"><JournalSelect aria-label="备份年份" value={String(year)} onChange={e=>setBackupYear(e.target.value)}>{backupYears.map(y=><option key={y} value={String(y)}>{y}</option>)}</JournalSelect><JournalButton className="button" disabled={backingUp || loading || !hasLoaded} onClick={exportBackup}><Download size={13}/>{backingUp?labelText('正在导出…'):'下载年度备份'}</JournalButton></Setting></Card></div></>}</RetainedPanel>
 </main></div><Toaster theme={theme} position="top-center" closeButton/></div></FirstJournalDay.Provider>;
}
function Setting({ label, children }: {
    label: string;
    children: React.ReactNode;
}) { return <div className="setting-row"><span>{label}</span><strong>{children}</strong></div>; }
