'use client';
import {labelText,language} from '../lib/locale';
import {timeZone} from '../lib/preferences';
import {readJournal} from '../lib/journal-request';
import {validTotal} from '../lib/billing-client-cache';
import {usageSources,usageSourceLabel,validPrivateUsageFilters,previousScope} from '../lib/usage-source';
import type {ReportFilters} from '../lib/report-export';
import { JournalButton, JournalSelect, JournalCheckbox } from '../components/journal-controls';
import { Alert } from '../components/ui/alert';
import { Card } from '../components/ui/card';
import { ArrowUpRight, Pin, Search, X } from 'lucide-react';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { JournalPageHeading, CatalogLoading, UsageHeading, useUsageDay, openUsageDay, UsageDashboard, UsageRangeControls, resolveUsageRange, type UsagePreset, type FeeTotal } from '../components/journal-shared';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '../components/ui/sheet';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '../components/ui/alert-dialog';
import { fmt, dayKey } from '../lib/journal';
import type {Project} from '../lib/journal-types';
import {canRestoreJournalTab,readTabCache,writeTabCache} from '../lib/tab-cache';
import {readUsageCache,writeUsageCache} from '../lib/usage-cache';
export type {Project} from '../lib/journal-types';
export type PrefetchFetch = <T>(path: string, signal?: AbortSignal) => Promise<T>;
type ProjectThread = { thread: string; title: string };
type ProjectSource = { source_key: string; label: string };
type ProjectDetailResponse = { threads: ProjectThread[]; sources: ProjectSource[] };
type UsageDailyRow = { day: string; tokens: number; input: number; output: number; cached: number | null; reasoning: number | null };
type UsageRankRow = { id?: string; name: string; total: number };
type UsageTaskRow = { thread: string; title: string; source?: string; project?: string; occurred: string; total: number };
type UsageResponse = { daily: UsageDailyRow[]; summary: { tasks?: number } | null; models: UsageRankRow[]; projects: UsageRankRow[]; tasks: UsageTaskRow[]; offset: number; nextOffset: number | null; availableModels: string[] };
type PublicationsResponse = { publication?: {status: 'pending' | 'published' | 'retry'; version:number} | null; settings: { enabled: boolean; url: string }; result?: 'disabled' | 'published' | 'unchanged' | 'retry' };
type PublicationAction = { action: 'settings'; enabled: boolean } | { action: 'process' };
type UsageFilterState = { source: string; from: string; to: string; preset: UsagePreset; project: string; model: string; offset: number };

const USAGE_FILTER_KEY = 'codex-journal:private-usage-filters:v1';
const PUBLICATIONS_KEY = 'codex-journal:private-publications:v2';
const validPublications = (value: unknown): value is PublicationsResponse => {
    const data = value as Partial<PublicationsResponse> | null;
    return !!data && typeof data.settings?.enabled === 'boolean' && typeof data.settings.url === 'string';
};

const DEFAULT_USAGE_FILTERS: UsageFilterState = { source: 'all', from: '', to: '', preset: 'all', project: '', model: '', offset: 0 };
const shanghaiDateFmt = new Intl.DateTimeFormat(language, { timeZone: timeZone });
const zhNumberFmt = new Intl.NumberFormat(language);
function safeShanghaiDate(value: string | null | undefined) {
    if (!value) return '—';
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? shanghaiDateFmt.format(ms) : '—';
}
function safeOccurredDay(value: string) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? dayKey(new Date(ms)) : '—';
}
const emptySubscribe = () => () => {};
function useHydrated() {
    return useSyncExternalStore(emptySubscribe, () => true, () => false);
}

class WorkspaceError extends Error {
    constructor(message: string, readonly status: number) { super(message); }
}
async function api<T = unknown>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
    const decode = async (response: Response) => {
        const text = await response.text();
        let data: (T & { error?: string }) | null = null;
        if (text) {
            try { data = JSON.parse(text) as T & { error?: string }; }
            catch {
                if (!response.ok) throw new WorkspaceError(response.status === 401 ? labelText('登录状态已过期，请刷新页面') : `暂时无法完成操作（HTTP ${response.status}）`, response.status);
                throw new WorkspaceError('响应数据格式无效，请重试', response.status);
            }
        }
        if (!response.ok) throw new WorkspaceError(data?.error || (response.status === 401 ? labelText('登录状态已过期，请刷新页面') : `暂时无法完成操作（HTTP ${response.status}）`), response.status);
        if (data === null) throw new WorkspaceError('响应数据为空，请重试', response.status);
        return data;
    };
    if (payload === undefined) return readJournal(path, signal, decode);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 20_000);
    try {
        return await decode(await fetch(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
        }));
    } catch (error) {
        if (controller.signal.aborted && !signal?.aborted) throw new WorkspaceError('请求超时，请稍后重试。', 408);
        throw error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}
function validUsageResponse(value: unknown): value is UsageResponse {
    const report = value as Partial<UsageResponse> | null;
    if (!report || !report.summary || !Number.isSafeInteger(report.offset)) return false;
    return Array.isArray(report.daily) && report.daily.every(row => row && typeof row.day === 'string'
        && Number.isSafeInteger(row.tokens) && row.tokens >= 0)
        && Array.isArray(report.tasks) && report.tasks.every(row => row && typeof row.thread === 'string'
            && typeof row.occurred === 'string' && Number.isFinite(Date.parse(row.occurred)))
        && [report.projects, report.models].every(rows => Array.isArray(rows)
            && rows.every(row => row && typeof row.name === 'string' && Number.isSafeInteger(row.total)))
        && Array.isArray(report.availableModels) && report.availableModels.every(model => typeof model === 'string')
        && (report.nextOffset === null || Number.isSafeInteger(report.nextOffset));
}

export const ProjectsPanel = memo(function ProjectsPanel({ pending, projects, onChanged, onOpen, actions }: {
    pending:boolean;
    actions?: import('react').ReactNode;
    projects: Project[];
    onChanged: (updated?: Project) => void;
    onOpen: (id: string) => void;
}) {
    const detailRequest = useRef(0);
    const detailController = useRef<AbortController | null>(null);
    const [detailLoading,setDetailLoading] = useState(false);
    const opener = useRef<HTMLElement | null>(null), mergeOpener = useRef<HTMLElement | null>(null);
    const projectScroll = useRef(0);
    const restoreProjectScroll = useCallback((node: HTMLDivElement | null) => {
        if (node) node.scrollTop = projectScroll.current;
    }, []);
    const [search, setSearch] = useState(''), [sort, setSort] = useState('recent');
    const [selected, setSelected] = useState<Project | null>(null);
    const [name, setName] = useState(''), [description, setDescription] = useState(''), [pinned, setPinned] = useState(false);
    const [target, setTarget] = useState(''), [splitName, setSplitName] = useState('');
    const [threads, setThreads] = useState<ProjectThread[]>([]), [sources, setSources] = useState<ProjectSource[]>([]);
    const [checked, setChecked] = useState<string[]>([]);
    const [message, setMessage] = useState(''), [success, setSuccess] = useState('');
    const [detailError, setDetailError] = useState('');
    const [busy, setBusy] = useState(false), [confirmMerge, setConfirmMerge] = useState<{id: string; name: string} | null>(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; detailController.current?.abort(); };
    }, []);
    function edit(p: Project) {
        setSplitName('');
        opener.current = document.activeElement as HTMLElement;
        setSelected(p); setName(p.name); setDescription(p.description); setPinned(!!p.pinned);
        setChecked([]); setThreads([]); setSources([]); setTarget(''); setConfirmMerge(null);
        setMessage(''); setSuccess('');
        void loadDetails(p);
    }
    async function loadDetails(p: Project) {
        detailController.current?.abort();
        const controller = new AbortController();
        detailController.current = controller;
        const request=++detailRequest.current;
        setDetailLoading(true);
        setDetailError('');
        try {
            const d = await api<ProjectDetailResponse>('/api/projects?id=' + encodeURIComponent(p.id), undefined, controller.signal);
            if(request!==detailRequest.current)return;
            const available = new Set(d.threads.map(t => t.thread));
            setChecked(list => list.filter(id => available.has(id)));
            setThreads(d.threads);
            setSources(d.sources);
        }
        catch (e) {
            if(request===detailRequest.current && !controller.signal.aborted)setDetailError((e as Error).message);
        } finally {
            if(request===detailRequest.current)setDetailLoading(false);
        }
    }
    const current = selected && projects.find(p => p.id === selected.id);
    const profileChanged = !!selected && !pending && (!current || current.name !== selected.name
        || current.description !== selected.description || !!current.pinned !== !!selected.pinned);
    const dirty = !!selected && (name !== selected.name || description !== selected.description || pinned !== !!selected.pinned);
    const splitting = !!(checked.length || splitName.trim());
    const notice = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (message || profileChanged) notice.current?.scrollIntoView({block: 'nearest'});
    }, [message, profileChanged]);
    function reviewProfile() {
        if (!current || !selected || busy) return;
        if (name === selected.name) setName(current.name);
        if (description === selected.description) setDescription(current.description);
        if (pinned === !!selected.pinned) setPinned(!!current.pinned);
        setSelected(current);
        setMessage('');
    }
    function closeEditor() {
        detailRequest.current++;
        detailController.current?.abort();
        setSelected(null);
    }
    async function mutate(action: 'edit' | 'merge' | 'split', extra: Record<string, unknown>) {
        if (!selected || busy || profileChanged || (action === 'split' && detailLoading)) return;
        setBusy(true);
        setMessage(''); setSuccess('');
        const expected = {name: selected.name, description: selected.description, pinned: !!selected.pinned};
        try {
            await api('/api/projects', {action, id: selected.id, expected, returnCatalog: false, ...extra});
            if (!mountedRef.current) return;
            const updated = action === 'edit' ? {...selected, name: name.trim(), description: description.trim(), pinned: Number(pinned)} : undefined;
            if (updated && splitting) {
                setSelected(updated);
                setName(name.trim());
                setDescription(description.trim());
            } else if (action === 'split' && dirty) {
                const moved = new Set(checked);
                setThreads(list => list.filter(t => !moved.has(t.thread)));
                setChecked([]);
                setSplitName('');
            } else {
                closeEditor();
            }
            onChanged(updated);
            setSuccess(action === 'split' ? '已将所选任务拆分到新项目' : '项目整理已保存');
        }
        catch (e) {
            if (!mountedRef.current) return;
            setMessage((e as Error).message);
            if (e instanceof WorkspaceError && e.status === 409) {
                onChanged();
                if (action === 'split') void loadDetails(selected);
            }
        }
        finally {
            if (mountedRef.current) setBusy(false);
        }
    }
    const deferredSearch = useDeferredValue(search);
    const list = useMemo(() => {
        const needle = deferredSearch.trim().toLowerCase();
        return projects
            .filter(p => !needle || (p.name + ' ' + p.description).toLowerCase().includes(needle))
            .sort((a, b) => b.pinned - a.pinned || (sort === 'name' ? a.name.localeCompare(b.name, language) : sort === 'total' ? b.total - a.total : (b.last_active || '').localeCompare(a.last_active || '')) || a.id.localeCompare(b.id));
    }, [projects, deferredSearch, sort]);
    const mergeTargets = useMemo(() => projects.filter(p => p.id !== selected?.id), [projects, selected?.id]);
    const targetName = useMemo(() => projects.find(p => p.id === target)?.name, [projects, target]);
    const checkedSet = useMemo(() => new Set(checked), [checked]);
    return <section className="usage-workspace catalog-workspace" aria-label={labelText('项目总览')}>
        <JournalPageHeading title={labelText('项目总览')} actions={actions}/>
        <div className="usage-control-bar catalog-toolbar">
            <div className="catalog-search">
                <Search size={16} aria-hidden="true"/>
                <Input type="search" aria-label={labelText('搜索项目')} placeholder="搜索项目名称或说明" value={search} onChange={e => setSearch(e.target.value)}/>
                {search && <JournalButton className="icon-button catalog-clear" aria-label="清除搜索" onClick={() => setSearch('')}><X size={14}/></JournalButton>}
            </div>
            <JournalSelect aria-label="项目排序" value={sort} onChange={e => setSort(e.target.value)}>
                <option value="recent">{labelText('最近活跃')}</option>
                <option value="total">{labelText('累计用量')}</option>
                <option value="name">名称</option>
            </JournalSelect>
            <span className="catalog-count" role="status">{pending ? '正在加载项目' : `${list.length} 个项目`}</span>
        </div>
        {!selected && success && <p role="status" className="workspace-message">{success}</p>}
        {pending && !projects.length ? <CatalogLoading toolbar={false}/> : <Card className="usage-detail-panel catalog-panel">
            <div className="usage-table-scroll" ref={restoreProjectScroll} onScroll={e => { projectScroll.current = e.currentTarget.scrollTop; }} tabIndex={0} role="region" aria-label="项目列表" aria-busy={pending}>
                <table className="usage-daily-table catalog-table">
                    <thead><tr><th scope="col">{labelText('项目')}</th><th scope="col" className="catalog-desktop">{labelText('累计用量')}</th><th scope="col" className="catalog-desktop">任务数</th><th scope="col" className="catalog-desktop">{labelText('最近活跃')}</th><th scope="col">{labelText('操作')}</th></tr></thead>
                    <tbody>{list.map(p => {
                        const lastActive = safeShanghaiDate(p.last_active);
                        return <tr key={p.id}>
                            <th scope="row">
                                <div className="catalog-item-heading">
                                    <JournalButton className="catalog-title" title={p.name} onClick={() => onOpen(p.id)}>{p.name}</JournalButton>
                                    {p.pinned ? <span className="catalog-pin" title={labelText('已置顶')}><Pin size={13} aria-hidden="true"/><span className="sr-only">{labelText('已置顶')}</span></span> : null}
                                </div>
                                {p.description && <p className="catalog-description">{p.description}</p>}
                                <span className="catalog-mobile catalog-meta">{fmt(p.total)} Token · {zhNumberFmt.format(p.tasks)} 个任务{p.last_active && <> · {lastActive}</>}</span>
                            </th>
                            <td className="catalog-desktop">{fmt(p.total)} <span className="catalog-meta">Token</span></td>
                            <td className="catalog-desktop">{zhNumberFmt.format(p.tasks)}</td>
                            <td className="catalog-desktop">{p.last_active ? <time dateTime={p.last_active}>{lastActive}</time> : lastActive}</td>
                            <td><JournalButton className="button catalog-action-btn" onClick={() => edit(p)}>{labelText('整理项目')}</JournalButton></td>
                        </tr>;
                    })}</tbody>
                </table>
                {!list.length && <p className="usage-table-empty">{pending ? '正在加载项目…' : '没有匹配的项目'}</p>}
            </div>
        </Card>}
        <Sheet open={!!selected} onOpenChange={open => {
            if (open || busy || confirmMerge) return;
            if ((dirty || splitting) && !window.confirm('有未保存的项目整理内容，确定放弃并关闭？')) return;
            closeEditor();
            setMessage('');
        }}>
            <SheetContent className="workspace-drawer" showCloseButton={!busy}
                onEscapeKeyDown={e => { if (busy || confirmMerge) e.preventDefault(); }}
                onCloseAutoFocus={e => { e.preventDefault(); opener.current?.focus(); }}
                onInteractOutside={e => { if (busy || confirmMerge) e.preventDefault(); }}>
                <SheetHeader><SheetTitle>{labelText('整理项目')}</SheetTitle><SheetDescription>编辑项目名称与归类。</SheetDescription></SheetHeader>
                {(message || success || profileChanged) && <div ref={notice} className="project-notice">
                    {message && <p role="alert">{message}</p>}
                    {success && <p role="status">{success}</p>}
                    {profileChanged && (current ? <>
                        <p>最新项目为「{current.name}」{current.pinned ? '，已置顶' : '，未置顶'}。{current.description || '暂无说明。'}</p>
                        <p>核对后会更新你未修改的字段，其余内容仍可编辑，保存后生效。</p>
                        <JournalButton className="button" disabled={busy} onClick={reviewProfile}>核对并保留我的修改</JournalButton>
                    </> : <p>此项目已被合并或移除，请先复制需要保留的内容。</p>)}
                </div>}
                <label>项目名称<Input disabled={busy} value={name} maxLength={60} onChange={e => setName(e.target.value)}/></label>
                <label>一句说明<Textarea disabled={busy} value={description} maxLength={180} onChange={e => setDescription(e.target.value)}/></label>
                <label className="check-row"><JournalCheckbox type="checkbox" disabled={busy} checked={pinned} onChange={e => setPinned(e.target.checked)}/>置顶此项目</label>
                <JournalButton className="button primary" disabled={busy || profileChanged || !name.trim()}
                    onClick={() => mutate('edit', {name, description, pinned})}>保存名称与说明</JournalButton>
                <hr/>
                <h3>来源目录</h3>
                {detailLoading && <i className="placeholder-line" aria-label="项目详情" aria-busy="true"/>}
                {detailError && <p role="alert" className="muted-copy">{detailError}
                    <JournalButton className="button" disabled={busy} onClick={() => selected && loadDetails(selected)}>重新加载任务</JournalButton>
                </p>}
                {sources.map(s => <p className="source-label" key={s.source_key}>{s.label}</p>)}
                {!detailLoading && !detailError && !sources.length && <p className="muted-copy">暂无关联来源目录。</p>}
                <hr/>
                <h3>合并到另一个项目</h3>
                <p className="muted-copy">将任务和后续来源归入目标项目。</p>
                <JournalSelect aria-label="合并目标" disabled={busy} value={targetName ? target : ''} onChange={e => setTarget(e.target.value)}>
                    <option value="">选择目标项目</option>
                    {mergeTargets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </JournalSelect>
                <JournalButton className="button" disabled={!targetName || busy || profileChanged} onClick={e => {
                    mergeOpener.current = e.currentTarget;
                    if (targetName) setConfirmMerge({id: target, name: targetName});
                }}>合并项目</JournalButton>
                <hr/>
                <h3>将选中任务拆成新项目</h3>
                <Input aria-label={labelText('新项目名称')} placeholder={labelText('新项目名称')} disabled={busy} value={splitName} maxLength={60} onChange={e => setSplitName(e.target.value)}/>
                <div className="split-tasks">{threads.length ? threads.map(t => {
                    const isChecked = checkedSet.has(t.thread);
                    return <label className="check-row" key={t.thread}>
                        <JournalCheckbox type="checkbox" aria-label={t.title} disabled={busy || detailLoading || (checked.length >= 500 && !isChecked)} checked={isChecked}
                            onChange={e => setChecked(prev => e.target.checked ? [...prev, t.thread] : prev.filter(x => x !== t.thread))}/>
                        <span title={t.title}>{t.title}</span>
                    </label>;
                }) : (!detailLoading && !detailError && <p className="muted-copy">暂无可拆分的任务。</p>)}</div>
                {checked.length >= 500 && <p role="status" className="muted-copy">一次最多拆分 500 个任务。</p>}
                <JournalButton className="button" disabled={busy || profileChanged || detailLoading || !!detailError || !checked.length || !splitName.trim()}
                    onClick={() => mutate('split', {name: splitName, threads: checked})}>拆分 {checked.length} 个任务</JournalButton>
                <AlertDialog open={!!confirmMerge} onOpenChange={open => { if (!open) setConfirmMerge(null); }}>
                    <AlertDialogContent onCloseAutoFocus={e => { e.preventDefault(); mergeOpener.current?.focus(); }}>
                        <AlertDialogHeader>
                            <AlertDialogTitle>确认合并全部任务</AlertDialogTitle>
                            <AlertDialogDescription className="[overflow-wrap:anywhere]">
                                将「{selected?.name}」的任务和后续来源归入「{confirmMerge?.name}」。
                                {(dirty || splitting) && '合并会丢弃未保存的编辑和拆分选择。'}
                                {(profileChanged || confirmMerge?.name !== targetName) && '项目已变化，请取消后重新核对。'}
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel disabled={busy}>{labelText('取消')}</AlertDialogCancel>
                            <AlertDialogAction disabled={busy || profileChanged || !confirmMerge || confirmMerge.name !== targetName}
                                onClick={() => confirmMerge && mutate('merge', {target: confirmMerge.id, targetName: confirmMerge.name})}>确认合并</AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </SheetContent>
        </Sheet>
    </section>;
});

const UsageRankingSection = memo(function UsageRankingSection({ title, values }: { title: string; values: UsageRankRow[] }) {
    const sum = values.reduce((s, r) => s + r.total, 0);
    return <section className="usage-ranking"><h3>{title}</h3>{values.length ? values.map((r, index) => <div className="usage-ranking-row" key={r.id || r.name}><span className="usage-ranking-index">{String(index + 1).padStart(2, '0')}</span><div><div><span title={r.name}>{r.name}</span><strong>{fmt(r.total)} <small>Token</small></strong></div><span className="usage-ranking-track"><i style={{ width: `${sum ? r.total / sum * 100 : 0}%` }}/></span></div><small>{sum ? (r.total / sum * 100).toFixed(1) : 0}%</small></div>) : <p className="usage-table-empty">{labelText('暂无记录')}</p>}</section>;
});

function validUsageFee(value:unknown):value is FeeTotal {
    const daily = (value as FeeTotal | null)?.daily;
    const charges = (value as FeeTotal | null)?.modelFees;
    if (charges !== undefined && (!Array.isArray(charges) || !charges.every(row => row && typeof row.name === 'string'
        && Number.isSafeInteger(row.tokens) && Number.isSafeInteger(row.unpricedTokens)
        && typeof row.usdPico === 'string' && /^\d+$/.test(row.usdPico)
        && (row.cnyPico === null || typeof row.cnyPico === 'string' && /^\d+$/.test(row.cnyPico))))) return false;
    return validTotal(value) && (daily === undefined || (Array.isArray(daily) && daily.every(row => validTotal(row) && typeof row.day === 'string')));
}

export const UsagePanel = memo(function UsagePanel({ initialDetailDay, overviewScope, today, onFilters, projects, actions, refreshRevision = 0, priceRevision = 0, prefetchFetch, initialUsage, initialUsageFee, initialUsageFeeNeedsRefresh = false, clientNavigation = false }: {
    initialDetailDay?: string;
    overviewScope?: Pick<ReportFilters,'source'|'project'|'model'> | null;
    today: string;
    onFilters: (filters: ReportFilters) => void;
    actions?: import('react').ReactNode;
    refreshRevision?: number;
    projects: Project[];
    prefetchFetch?: PrefetchFetch;
    priceRevision?: number;
    initialUsage?: UsageResponse|null;
    initialUsageFee?: FeeTotal|null;
    initialUsageFeeNeedsRefresh?: boolean;
    clientNavigation?: boolean;
}) {
    const hydrated = useHydrated();
    const [restoreCache, enableCache] = useState(() => canRestoreJournalTab(clientNavigation));
    const inspectDay = useCallback((day:string) => {
        // The direct-entry report is now in the tab cache. Reuse it on Back.
        enableCache(true);
        openUsageDay(day);
    }, []);
    const [savedFilters, setFilters] = useState<UsageFilterState>(() => {
        const saved = restoreCache ? readTabCache(USAGE_FILTER_KEY, validPrivateUsageFilters) : null;
        const filters = saved ? { ...saved, preset: saved.preset as UsagePreset } : DEFAULT_USAGE_FILTERS;
        return overviewScope ? { ...filters, ...overviewScope, offset:0 } : filters;
    });
    const detailDay = useUsageDay(today, initialDetailDay);
    const [dayPage, setDayPage] = useState({day:'',offset:0});
    const rangeFilters = useMemo(() => resolveUsageRange(savedFilters,today), [savedFilters,today]);
    const filters = useMemo(() => detailDay ? {
        ...rangeFilters, preset:'custom' as const, from:detailDay, to:detailDay,
        offset:dayPage.day===detailDay ? dayPage.offset : 0,
    } : rangeFilters, [rangeFilters,detailDay,dayPage]);
    const { source, from, to, preset, project, model, offset } = filters;
    const [initialFeeQuery] = useState(() => initialDetailDay ? 'source=all&from='+initialDetailDay+'&to='+initialDetailDay : 'source=all&to=' + today);
    const initialQuery = initialFeeQuery + '&offset=0';
    const [models, setModels] = useState<string[]>([]);
    const [attempt, setAttempt] = useState(0);
    const [settledKey, setSettledKey] = useState(() => initialUsage ? initialQuery + '#0#0' : '');
    const [errorState, setErrorState] = useState<{ key: string; message: string } | null>(null);
    const [feeSettledKey, setFeeSettledKey] = useState(() => initialUsageFee ? initialFeeQuery + '#0#0' : '');
    const [feeFailure, setFeeFailure] = useState('');
    const [feeAttempt, setFeeAttempt] = useState(0);
    const retryFee = useCallback(() => setFeeAttempt(n => n + 1), []);

    const updateFilters = useCallback((patch: Partial<UsageFilterState>, resetOffset = true) => {
        if (detailDay) {
            setDayPage({day:detailDay, offset:patch.offset ?? 0});
            if (!resetOffset) return;
        }
        setFilters(prev => ({ ...resolveUsageRange(prev,today), ...patch, ...(resetOffset ? { offset: 0 } : {}) }));
    }, [today, detailDay]);

    useEffect(() => {
        if (rangeFilters !== DEFAULT_USAGE_FILTERS) writeTabCache(USAGE_FILTER_KEY, rangeFilters);
    }, [rangeFilters]);

    useEffect(() => {
        if (hydrated) onFilters({ source, from, to, project, model, preset });
    }, [hydrated, onFilters, source, from, to, project, model, preset]);

    const invalidRange = !!from && !!to && from > to;
    const filterQuery = useMemo(
        () => new URLSearchParams({ source, ...(from ? { from } : {}), to: to || today, ...(project ? { project } : {}), ...(model ? { model } : {}) }).toString(),
        [source, from, to, today, project, model],
    );
    const query = filterQuery + '&offset=' + offset;
    const requestKey = `${query}#${refreshRevision}#${attempt}`;
    const feeRequestKey = `${filterQuery}#${refreshRevision + priceRevision}#${attempt + feeAttempt}`;

    const hasCustomFilters = filters !== DEFAULT_USAGE_FILTERS;
    const cachedUsage = useMemo(
        () => (!invalidRange && (restoreCache || hasCustomFilters) ? readUsageCache('private-usage', query, validUsageResponse) : null),
        [restoreCache, hasCustomFilters, invalidRange, query],
    );
    const cachedFee = useMemo(
        () => (!invalidRange && (restoreCache || priceRevision > 0 || hasCustomFilters) ? readUsageCache('private-usage-fee', filterQuery, validUsageFee) : null),
        [restoreCache, priceRevision, hasCustomFilters, invalidRange, filterQuery],
    );
    const [data, setData] = useState<(UsageResponse & { _query: string }) | null>(() => {
        const seed = initialUsage ?? cachedUsage;
        return seed ? { ...seed, _query: initialUsage ? initialQuery : query } : null;
    });
    const [cost, setCost] = useState<{ query: string; fee: FeeTotal; priceRevision: number } | null>(() => {
        const seed = priceRevision === 0 ? initialUsageFee ?? cachedFee : cachedFee;
        return seed ? { query: !priceRevision && initialUsageFee ? initialFeeQuery : filterQuery, fee: seed, priceRevision } : null;
    });
    const initialUsageKey = initialQuery + '#0#0';
    const initialFeeKey = initialFeeQuery + '#0#0';
    const onInitialUsageQuery = useRef(true);
    const onInitialFeeQuery = useRef(true);
    const feeSeedCached = useRef(false);
    const feeSeedNeedsRefresh = useRef(initialUsageFeeNeedsRefresh);

    useEffect(() => {
        if (!hydrated) return;
        if (requestKey !== initialUsageKey) onInitialUsageQuery.current = false;
        if (invalidRange) return;
        if (initialUsage && onInitialUsageQuery.current) {
            writeUsageCache('private-usage', query, initialUsage);
            return;
        }
        let active = true;
        const controller = new AbortController();
        const fresh = attempt > 0;
        const path = '/api/usage?view=report&' + query;
        const promise = prefetchFetch && !fresh
            ? prefetchFetch<UsageResponse>(path, controller.signal)
            : api<UsageResponse>(path, undefined, controller.signal);
        promise.then(value => {
            if (!validUsageResponse(value)) throw Error('用量数据格式无效');
            if (!active) return;
            setData({ ...value, _query: query });
            setModels(value.availableModels);
            setErrorState(null);
            setSettledKey(requestKey);
            writeUsageCache('private-usage', query, value);
        }).catch(e => {
            if (!active || controller.signal.aborted) return;
            const hasFallback = !!(readUsageCache('private-usage', query, validUsageResponse));
            setErrorState({ key: requestKey, message: (hasFallback ? '更新失败 · 显示上次数据。' : '') + (e as Error).message });
            setSettledKey(requestKey);
        });
        return () => { active = false; controller.abort(); };
    }, [hydrated, invalidRange, query, requestKey, refreshRevision, attempt, prefetchFetch, initialUsage, initialUsageKey]);

    useEffect(() => {
        if (!hydrated) return;
        if (feeRequestKey !== initialFeeKey) onInitialFeeQuery.current = false;
        if (invalidRange) return;
        const hasSeed = !!initialUsageFee && onInitialFeeQuery.current;
        if (hasSeed) {
            if (!feeSeedCached.current) {
                writeUsageCache('private-usage-fee', filterQuery, initialUsageFee);
                feeSeedCached.current = true;
            }
            if (!feeSeedNeedsRefresh.current) return;
        }
        let active = true;
        const controller = new AbortController();
        const fresh = attempt > 0 || feeAttempt > 0;
        const path = '/api/overview?view=fee&' + filterQuery;
        const promise = prefetchFetch && !fresh && !hasSeed
            ? prefetchFetch<{ fee: FeeTotal }>(path, controller.signal)
            : api<{ fee: FeeTotal }>(path, undefined, controller.signal);
        promise.then(value => {
            if (!validUsageFee(value.fee)) throw Error('费用数据格式无效');
            if (!active) return;
            if (hasSeed) feeSeedNeedsRefresh.current = false;
            setCost({ query: filterQuery, fee: value.fee, priceRevision });
            setFeeFailure('');
            setFeeSettledKey(feeRequestKey);
            writeUsageCache('private-usage-fee', filterQuery, value.fee);
        }).catch(() => {
            if (!active || controller.signal.aborted) return;
            if (hasSeed) feeSeedNeedsRefresh.current = false;
            setFeeFailure(feeRequestKey);
            setFeeSettledKey(feeRequestKey);
        });
        return () => { active = false; controller.abort(); };
    }, [hydrated, invalidRange, filterQuery, feeRequestKey, refreshRevision, priceRevision, attempt, feeAttempt, prefetchFetch, initialUsageFee, initialFeeKey]);

    const loading = !invalidRange && settledKey !== requestKey && !cachedUsage;
    const error = errorState?.key === requestKey ? errorState.message : '';
    const visible = invalidRange
        ? null
        : data?._query === query
            ? data
            : cachedUsage ?? (loading && !detailDay ? data : null);
    // Usage and pricing arrive independently. If an old report is retained
    // while switching filters, only pair it with its own cost. Pages of one
    // filter set deliberately share a fee.
    const isStale = loading && !!visible && data?._query !== query && !cachedUsage;
    const visibleFilter = isStale ? data?._query.split('&offset=')[0] : filterQuery;
    const visibleFee = !visible || !visibleFilter
        ? undefined
        : cost?.priceRevision === priceRevision && cost.query === visibleFilter
            ? cost.fee
            : (visibleFilter === filterQuery ? cachedFee : readUsageCache('private-usage-fee', visibleFilter, validUsageFee)) ?? undefined;
    const feePending = !invalidRange && !visibleFee && (loading || feeSettledKey !== feeRequestKey);
    const retryVisibleFee = !invalidRange && !isStale && feeFailure === feeRequestKey;
    const availableModels = visible?.availableModels ?? models;
    const rows = useMemo(() => (visible?.daily ?? []).filter(d => d.day <= today), [visible?.daily, today]);
    const handleRangeChange = useCallback((value: { preset: UsagePreset; from: string; to: string }) => {
        updateFilters({ preset: value.preset, from: value.from, to: value.to });
    }, [updateFilters]);
    const details = useMemo(() => [
        {
            id: 'ranking',
            label: labelText('项目用量'),
            content: <div className="usage-ranking-grid" style={isStale ? { opacity: 0.65, transition: 'opacity 150ms ease' } : undefined}><UsageRankingSection title={labelText('项目用量')} values={visible?.projects ?? []}/></div>,
        },
        {
            id: 'tasks',
            label: labelText('活动明细'),
            content: <div className="usage-activity-detail" style={isStale ? { opacity: 0.65, transition: 'opacity 150ms ease' } : undefined}><div className="usage-table-scroll" tabIndex={0} role="region" aria-label="活动用量明细" aria-busy={loading}><table className="usage-daily-table"><thead><tr><th>{labelText('活动')}</th><th>{labelText('来源')}</th><th>{labelText('项目')}</th><th>{labelText('日期')}</th><th>Token</th></tr></thead><tbody>{(visible?.tasks ?? []).map(t => <tr key={t.thread}><th scope="row" title={t.title}>{t.title}</th><td>{t.source ? usageSourceLabel(t.source) : '—'}</td><td title={t.project || '未分类'}>{t.project || '未分类'}</td><td>{safeOccurredDay(t.occurred)}</td><td>{zhNumberFmt.format(Number(t.total))}</td></tr>)}</tbody></table>{!visible?.tasks.length && <p className="usage-table-empty">暂无活动记录</p>}</div><div className="usage-pagination"><JournalButton className="button" disabled={!offset || loading} onClick={() => updateFilters({ offset: Math.max(0, offset - 30) }, false)}>{labelText('上一页')}</JournalButton><span>第 {(visible?.offset ?? offset) / 30 + 1} 页 · {visible?.summary?.tasks ?? 0} 个活动</span><JournalButton className="button" disabled={!visible || visible.nextOffset === null || loading} onClick={() => { if (visible?.nextOffset !== null && visible?.nextOffset !== undefined) updateFilters({ offset: visible.nextOffset }, false); }}>{labelText('下一页')}</JournalButton></div></div>,
        },
    ], [visible, offset, loading, isStale, updateFilters]);

    return <section className="usage-workspace" aria-label={labelText('用量与费用')}><UsageHeading actions={actions}/>
        <UsageRangeControls detailDay={detailDay} today={today} preset={preset} from={from} to={to} onChange={handleRangeChange}><JournalSelect aria-label="累计用量来源" value={source} onChange={e => updateFilters({ source: e.target.value })}>{usageSources.map(value => <option key={value} value={value}>{usageSourceLabel(value)}</option>)}</JournalSelect><JournalSelect aria-label="累计用量项目" value={project} onChange={e => updateFilters({ project: e.target.value })}><option value="">{labelText('所有项目')}</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</JournalSelect><JournalSelect aria-label="累计用量模型" value={model} onChange={e => updateFilters({ model: e.target.value })}><option value="">{labelText('所有模型')}</option>{availableModels.map(m => <option key={m}>{m}</option>)}</JournalSelect></UsageRangeControls>
        {isStale && data && <span role="status" className="report-updating">正在更新，当前显示 {previousScope(data._query,projects)}</span>}
        {error && <JournalButton className="button usage-retry" onClick={() => setAttempt(n => n + 1)}>重新加载</JournalButton>}
        <UsageDashboard onDay={isStale ? undefined : inspectDay} detailDay={detailDay} days={rows} models={visible?.models ?? []} loading={!invalidRange && loading} error={invalidRange ? '开始日期不能晚于结束日期。' : error} fee={visibleFee} feePending={feePending} onRetryFee={retryVisibleFee ? retryFee : undefined} details={details}/>
    </section>;
});

export const PublicPanel = memo(function PublicPanel({ refreshRevision = 0, prefetchFetch, clientNavigation = false }: {
    refreshRevision?: number;
    prefetchFetch?: PrefetchFetch;
    clientNavigation?: boolean;
}) {
    const loadRequest = useRef(0);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const [retryAction,setRetryAction] = useState<PublicationAction | null>(null);
    const [notice,setNotice] = useState('');
    const submitting = useRef(false);
    const [attempt, setAttempt] = useState(0);
    const [data, setData] = useState<PublicationsResponse | null>(() => canRestoreJournalTab(clientNavigation) ? readTabCache(PUBLICATIONS_KEY, validPublications) : null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    useEffect(() => {
        // Mutations return updated settings. A refresh begun during a write
        // could otherwise replace it with a snapshot from before the commit.
        if (submitting.current) return;
        let active = true;
        const controller = new AbortController();
        const request = ++loadRequest.current;
        const fresh = attempt > 0;
        const promise = prefetchFetch && !fresh
            ? prefetchFetch<PublicationsResponse>('/api/publications', controller.signal)
            : api<PublicationsResponse>('/api/publications', undefined, controller.signal);
        promise.then(next => {
            if (!validPublications(next)) throw Error("同步设置格式无效");
            if (active && request === loadRequest.current) {
                setData(next);
                writeTabCache(PUBLICATIONS_KEY, {settings:next.settings});
                setError('');
                setNotice('');
                setRetryAction(null);
            }
        }).catch(() => {
            if (active && request === loadRequest.current && !controller.signal.aborted) {
                setRetryAction(null);
                setNotice('');
                setError('读取同步设置失败。');
            }
        });
        return () => { active = false; controller.abort(); };
    }, [refreshRevision, attempt, prefetchFetch]);
    async function act(payload: PublicationAction) {
        if (submitting.current || (payload.action==='process' && !data?.settings.enabled)) return;
        setRetryAction(null);
        setNotice('');
        submitting.current = true;
        const request = ++loadRequest.current;
        setBusy(true);
        setError('');
        try {
            const next = await api<PublicationsResponse>('/api/publications', payload);
            if (!mountedRef.current || request !== loadRequest.current) return;
            if (!validPublications(next)) throw Error('同步设置格式无效');
            setData(next);
            writeTabCache(PUBLICATIONS_KEY, {settings:next.settings});
            if (next.result==='retry') {
                setRetryAction({ action:'process' });
                setError('公开用量同步失败，个人站的数据已保留');
            } else if (next.result==='published') setNotice('公开用量已同步');
            else if (next.result==='unchanged') setNotice('用量没有变化，无需更新');
        }
        catch {
            if (!mountedRef.current || request !== loadRequest.current) return;
            if (payload.action === 'settings') {
                // A lost response can follow a successful write. Read the switch
                // back before offering another change, without replaying a POST.
                setRetryAction(null);
                try {
                    const current = await api<PublicationsResponse>('/api/publications');
                    if (!mountedRef.current || request !== loadRequest.current) return;
                    if (!validPublications(current)) throw Error('同步设置格式无效');
                    setData(current);
                    writeTabCache(PUBLICATIONS_KEY, {settings:current.settings});
                    if (current.settings.enabled !== payload.enabled) setError('设置未更新，已显示当前状态');
                } catch {
                    if (mountedRef.current && request === loadRequest.current) {
                        setData(null);
                        setError('未能确认同步设置，请重试');
                    }
                }
            } else {
                setRetryAction(payload);
                setError('未收到同步确认，请重试');
            }
        }
        finally {
            submitting.current = false;
            if (mountedRef.current) setBusy(false);
        }
    }
    // Only settings are cached. A previously successful delivery doesn't
    // confirm a later attempt whose acknowledgement never arrived.
    const status = data?.publication?.status;
    const delivery = status === 'published' ? '上次公开更新已送达'
        : status === 'retry' ? '公开更新待重试，个人站的数据已保留'
        : status === 'pending' ? '公开更新待发送' : '';
    return <section className="publication-controls" aria-labelledby="publication-heading" aria-busy={busy || (!data && !error)}>
        {!data && !error && <span role="status">{labelText('正在读取同步设置…')}</span>}
        {error && <Alert className="error-banner">{error}<JournalButton disabled={busy} onClick={() => retryAction ? void act(retryAction) : setAttempt(n => n + 1)}>{labelText('重试')}</JournalButton></Alert>}
        {data && <>
            <div className="publication-row">
                <span className="catalog-setting-title">自动同步用量</span>
                <span className="catalog-setting-state" role="status"><i className={data.settings.enabled ? 'dot' : ''} aria-hidden="true"/>{data.settings.enabled ? '已开启' : '已暂停'}</span>
                <p id="sync-feedback" role="status">{busy?'正在处理…':!data.settings.enabled?'已暂停，访客仍可查看上次公开的用量':error?'':notice || delivery}</p>
                <div className="catalog-toolbar-actions">
                    <JournalButton className="button" disabled={busy} onClick={() => act({ action: 'settings', enabled: !data.settings.enabled })}>{data.settings.enabled ? '暂停自动同步' : '开启自动同步'}</JournalButton>
                    <JournalButton className="button" disabled={busy || !data.settings.enabled} aria-describedby="sync-feedback" onClick={() => act({ action: 'process' })}>立即同步</JournalButton>
                    {data.settings.url && <JournalButton className="button" asChild><a href={data.settings.url} target="_blank" rel="noreferrer">打开访客展示站<ArrowUpRight size={14} aria-hidden="true"/></a></JournalButton>}
                </div>
            </div>
        </>}
    </section>;
});
