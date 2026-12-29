'use client';
import {labelText,language} from '../lib/locale';
import {unit as moneyUnit,amountOf,modelAmount,pricedCount} from '../lib/presentation';
import {FirstJournalDay} from '../components/journal-shared';
import Link from 'next/link';
import { JournalButton } from '../components/journal-controls';
import { Alert } from '../components/ui/alert';
import { Card } from '../components/ui/card';
import { useJournalOnline, useJournalRefresh } from '../hooks/use-journal-refresh';
import { clearTabCache, markJournalHydrated, readTabCache, writeTabCache } from '../lib/tab-cache';
import { PublicTokenOverview, type PublicDayUsage } from './public-token-overview';
import { JournalPageHeading, ScrollbarVisibility, ThemeToggle, FeeSummary, feeMoney, type FeeTotal, OverviewStats, type ActivityExtent, ActivityPanel, openUsageDay, useUsageDay, useSlidingIndicator, formatTokens } from '../components/journal-shared';
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { readJournal } from '../lib/journal-request';
import { count, isRecord, validDay, validTotals, validBilling, validUsage, validDisplayModels, type DisplayModel } from '../lib/calendar-schema';
import { journalLocation, syncJournalAddress, type JournalLocation } from '../lib/journal-location';
import { Activity, Command, Compass, RefreshCw } from 'lucide-react';
import { dayKey } from '../lib/calendar';

type Day = {
    day: string;
    tokens: number;
    tasks?: number;
    projects?: number;
    tasksIncomplete?: boolean;
    projectsIncomplete?: boolean;
    hours?: number[];
    billing?: FeeTotal;
    usage?: PublicDayUsage;
    models?: DisplayModel[];
};
type Calendar = {
    coverageApproximate?: boolean;
    liveFx?: import("../lib/live-fx").LiveFx;
    days: Day[];
    coverage: {
        start: string;
        end: string;
    }[];
    periods?: {
        key: string;
        tasks: number;
        projects: number;
    }[];
    totals?: { tasks: number; projects: number; tasksIncomplete: boolean; projectsIncomplete: boolean };
};
type CalendarState = {
    data: Calendar;
    hasLoaded: boolean;
    settledRevision: number;
    error: boolean;
};

const emptySubscribe = () => () => {};
const number = new Intl.NumberFormat(language);
function yuan(pico:string|null){
    if(pico==null)return '—';
    return moneyUnit+feeMoney(pico);
}

const EMPTY_CALENDAR: Calendar = { days: [], coverage: [], periods: [] };
const PUBLIC_CALENDAR_PATH = '/api/calendar?view=dashboard';
const PUBLIC_CALENDAR_KEY = 'codex-journal:public-dashboard:v3';
const ZERO_BIGINT = BigInt(0);
const NAV_ITEMS = [
    { id: 'month', label: labelText('探索总览'), Icon: Compass },
    { id: 'usage', label: labelText('用量与费用'), Icon: Activity },
] as const;

// Only retain snapshots that the cards, table and BigInt totals can render.
function validCalendar(value: unknown): value is Calendar {
    if (!isRecord(value) || !Array.isArray(value.days) || !Array.isArray(value.coverage)) return false;
    if (value.totals !== undefined && !validTotals(value.totals)) return false;
    if (!value.coverage.every(c => isRecord(c) && validDay(c.start) && validDay(c.end) && c.start <= c.end)) return false;
    const seen = new Set<string>();
    for (const row of value.days) {
        if (!isRecord(row) || !validDay(row.day) || seen.has(row.day) || !count(row.tokens)) return false;
        seen.add(row.day);
        if (row.billing !== undefined && !validBilling(row.billing, row.tokens)) return false;
        if (row.usage !== undefined && !validUsage(row.usage, row.tokens, row.billing)) return false;
        if (row.models !== undefined && !validDisplayModels(row.models, row.tokens, row.billing)) return false;
    }
    return true;
}

type DashboardSnapshot = { etag: string | null; data: Calendar };

function readDashboard(signal: AbortSignal, previous: DashboardSnapshot | null): Promise<DashboardSnapshot> {
    // Pair a validator with its exact, previously decoded body in this tab.
    // A 304 now skips JSON decoding, storage writes and chart recomputation.
    const etag = previous?.etag;
    return readJournal(PUBLIC_CALENDAR_PATH, signal, async response => {
        if (response.status === 304 && previous && etag) return previous;
        if (!response.ok) throw Error('用量读取失败');
        const data: unknown = await response.json();
        if (!validCalendar(data)) throw Error('用量格式无效');
        return { etag: response.headers.get('etag'), data };
    }, etag ? { headers: { 'If-None-Match': etag } } : { cache: 'no-cache' });
}

const percent = new Intl.NumberFormat(language, {style:'percent', maximumFractionDigits:1});
function DailyUsage({entry, missingModels}: {entry: Day; missingModels:boolean}) {
    const {tokens, usage, billing} = entry;
    const rows = usage ? [
        {title:labelText('输入'), value:usage.input, detail:'其中缓存', subset:usage.cached},
        {title:labelText('输出'), value:usage.output},
    ] : [];
    return <>
        <dl className="day-amounts">
            <div><dt>Token 总量</dt><dd>{number.format(tokens)}</dd></div>
            <div><dt>{labelText('预估费用')}</dt>
                <dd>{!billing ? '待同步' : !billing.pricedTokens ? '—'
                    : yuan(pricedCount(billing) ? amountOf(billing) : null)}</dd>

            </div>
        </dl>
        {missingModels && <p className="day-missing">模型明细待同步，已显示当日汇总</p>}
        {usage ? <>
            <div className="day-share" aria-hidden="true"><i style={{width: Math.min(100, Math.max(0, 100 * usage.input / Math.max(1, tokens))) + '%'}} /></div>
            <table>
                <thead><tr><th scope="col">构成</th><th scope="col">{labelText('Token 用量')}</th><th scope="col">占比</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.title}>
                    <th scope="row">{row.title}{row.detail && <small>{row.detail}</small>}</th>
                    <td>{number.format(row.value)}{row.detail && <small>{row.subset == null ? '暂无明细' : number.format(row.subset)}</small>}</td>
                    <td>{percent.format(row.value / Math.max(1, tokens))}</td>
                </tr>)}</tbody>
            </table>
        </> : <p className="day-missing">当日用量构成待同步</p>}
    </>;
}

export default function Journal({
    initialLocation,
    initialDay,
    initialCalendar = null,
    initialCalendarStale = false,
    initialCalendarETag = null,
}: {
    initialCalendar?: Calendar | null;
    initialCalendarStale?: boolean;
    initialCalendarETag?: string | null;
    initialDay: string;
    initialLocation: JournalLocation<'journal' | 'usage'>;
}) {
    useEffect(() => {
        markJournalHydrated();
        for (const suffix of ['dashboard:v1','dashboard:v2','reading:v1','note-index:v2','note-recent:v2']) {
            clearTabCache('codex-journal:public-' + suffix);
        }
    }, []);
    const [breakdown, setBreakdown] = useState<'models' | 'usage'>('models');
    const breakdownTrackRef = useSlidingIndicator(breakdown);
    const hydrated = useSyncExternalStore(emptySubscribe, () => true, () => false);
    // The first browser render must agree with the server even across midnight.
    const [clientDay, setToday] = useState(() => dayKey());
    const today = hydrated ? clientDay : initialDay;
    const usageDetailDay = useUsageDay(today, initialLocation.detailDay);
    const [date, setDate] = useState(initialLocation.date);
    const [view, setView] = useState<'month' | 'week' | 'day'>(initialLocation.view);
    const [page, setPageState] = useState<'journal' | 'usage'>(initialLocation.page);
    const setPage = useCallback((value: 'journal' | 'usage') => {
        setToday(dayKey());
        setPageState(value);
    }, []);
    const [activityExtent, setActivityExtent] = useState<ActivityExtent>('all');
    const online = useJournalOnline();
    const didSyncUrlRef = useRef(false);

    useEffect(() => {
        const restore = () => {
            const next = journalLocation(new URLSearchParams(location.search), dayKey(), ['journal', 'usage'] as const, {tokens:'usage'});
            syncJournalAddress(next, true);
            setDate(next.date);
            setView(next.view);
            setPage(next.page);
        };
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [setPage]);

    useEffect(() => {
        syncJournalAddress({ page, date, view }, !didSyncUrlRef.current);
        didSyncUrlRef.current = true;
    }, [date, view, page]);

    const [revision, setRevision] = useState(0);
    const refresh = useJournalRefresh(() => {
        setToday(dayKey());
        setRevision(n => n + 1);
    });

    const validatedCalendar = useRef<DashboardSnapshot | null>(
        initialCalendar && initialCalendarETag ? { data: initialCalendar, etag: initialCalendarETag } : null,
    );
    const initialCalendarRef = useRef(initialCalendar);
    const initialCalendarStaleRef = useRef(initialCalendarStale);
    const [calendarState, setCalendarState] = useState<CalendarState>(() => {
        return { data: initialCalendar ?? EMPTY_CALENDAR, hasLoaded: !!initialCalendar, settledRevision: initialCalendar ? 0 : -1, error: false };
    });

    const calendarLoading = calendarState.settledRevision !== revision;
    const calendarError = calendarState.error;
    const cachedCalendar = useMemo(() => hydrated && !calendarState.hasLoaded
        ? readTabCache(PUBLIC_CALENDAR_KEY, validCalendar) : null, [hydrated, calendarState.hasLoaded]);
    const calendar = cachedCalendar ?? calendarState.data;
    const hasLoaded = calendarState.hasLoaded || !!cachedCalendar;
    const loading = calendarLoading;
    const error = calendarError ? (hasLoaded ? '更新失败，已保留上次统计。' : '暂时无法加载用量，请稍后重试。') : '';

    useEffect(() => {
        const seed = revision === 0 ? initialCalendarRef.current : null;
        if (seed) {
            writeTabCache(PUBLIC_CALENDAR_KEY, seed);
            if (!initialCalendarStaleRef.current) return;
        }
        const controller = new AbortController();
        const previous = validatedCalendar.current;
        readDashboard(controller.signal, previous)
            .then(snapshot => {
                if (controller.signal.aborted) return;
                if (snapshot !== previous) {
                    validatedCalendar.current = snapshot;
                    writeTabCache(PUBLIC_CALENDAR_KEY, snapshot.data);
                }
                setCalendarState({ data: snapshot.data, hasLoaded: true, settledRevision: revision, error: false });
            })
            .catch(() => {
                if (!controller.signal.aborted && !seed) {
                    setCalendarState(prev => ({ ...prev, settledRevision: revision, error: true }));
                }
            });
        return () => controller.abort();
    }, [revision]);

    const approximate = calendar.coverageApproximate !== false;
    const overviewDays = calendar.days;
    const overviewCovered = overviewDays.length > 0;
    const overviewCounts = calendar.totals;

    const { overviewTotal, activeDays, feeTotal, tasksIncomplete, projectsIncomplete } = useMemo(() => {
        let total = 0;
        let active = 0;
        let usd = ZERO_BIGINT;
        let cny = ZERO_BIGINT;
        let pricedTokens = 0;
        let unpricedTokens = 0;
        let cnyTokens = 0;
        let tasksInc = false;
        let projectsInc = false;
        for (const d of overviewDays) {
            total += d.tokens;
            if (d.tokens > 0) active++;
            const f = d.billing;
            if (f) {
                usd += BigInt(f.usdPico);
                cny += BigInt(f.cnyPico);
                pricedTokens += f.pricedTokens;
                unpricedTokens += f.unpricedTokens;
                cnyTokens += f.cnyTokens;
            } else {
                unpricedTokens += d.tokens;
            }
            if (!overviewCounts) {
                if (!tasksInc && Boolean(d.tasksIncomplete)) tasksInc = true;
                if (!projectsInc && Boolean(d.projectsIncomplete)) projectsInc = true;
            }
        }
        return {
            overviewTotal: total,
            activeDays: active,
            feeTotal: {
                usdPico: String(usd),
                cnyPico: String(cny),
                pricedTokens,
                unpricedTokens,
                cnyTokens,
            } as FeeTotal,
            tasksIncomplete: overviewCounts ? overviewCounts.tasksIncomplete : tasksInc,
            projectsIncomplete: overviewCounts ? overviewCounts.projectsIncomplete : projectsInc,
        };
    }, [overviewDays, overviewCounts]);

    const years = useMemo(() => {
        const set = new Set<number>();
        for (const d of overviewDays) set.add(Number(d.day.slice(0, 4)));
        return [...set];
    }, [overviewDays]);

    const viewingCurrentYear = date.slice(0, 4) === today.slice(0, 4);

    const changeActivityExtent = useCallback((value: ActivityExtent) => {
        setActivityExtent(value);
        if (value === 'year' && !viewingCurrentYear) setDate(today);
    }, [viewingCurrentYear, today]);

    const jumpToActivityYear = useCallback((value: number) => {
        const last = calendar.days.findLast(d=>d.tokens>0 && d.day.startsWith(value+'-'));
        setDate(value === Number(today.slice(0, 4)) ? today : last?.day ?? `${value}-12-31`);
        setActivityExtent('all');
    }, [today,calendar.days]);

    const choose = useCallback((d: string, detail = false) => startTransition(() => {
        setPage('journal');
        setDate(d);
        if (detail) setView('day');
    }), [setPage]);

    const selectRecentDay = useCallback((d: string) => {
        if (page === 'usage') {
            setDate(d);
            openUsageDay(d);
        } else {
            choose(d);
        }
    }, [page, choose]);

    const inspectOverview = useCallback((day:string) => {
        openUsageDay(day);
        setPage('usage');
    },[setPage]);

    const handleActivitySelect = useCallback((d: string) => choose(d, true), [choose]);

    const selectNav = useCallback((id: typeof NAV_ITEMS[number]['id']) => startTransition(() => {
        if (id === 'usage') setPage('usage');
        else {
            setPage('journal');
            setView(id);
        }
    }), [setPage]);

    const dayMap = useMemo(() => new Map(calendar.days.map(d => [d.day, d])), [calendar.days]);
    const selectedDay = dayMap.get(date);
    const showModels = useCallback(() => setBreakdown('models'), []);
    const showUsage = useCallback(() => setBreakdown('usage'), []);
    // A coverage interval can be approximate. Only an explicit row confirms a zero.
    const showSummary = !!selectedDay?.tokens && (breakdown === 'usage' || !selectedDay?.models?.length);
    const emptyUsage = !hasLoaded ? (loading ? '正在加载用量…' : '用量暂不可用')
        : !selectedDay ? '当天暂无数据'
        : selectedDay.tokens === 0 ? '当天用量为 0 Token'
        : '当日共 ' + number.format(selectedDay.tokens) + ' Token，模型明细待同步';
    const recentDays = useMemo(() => calendar.days.filter(d => d.tokens > 0).slice(-5).reverse(), [calendar.days]);
    const selectedNav = page === 'usage' ? 'usage' : 'month';

    const refreshControls = useMemo(() => (
        <div className="topbar-right">
            <span className={online ? 'sync-status' : 'sync-status muted'} role="status"><i className="dot" />{!online ? labelText('已离线 · 恢复后自动更新') : error ? (hasLoaded ? labelText('更新失败 · 显示上次数据') : labelText('加载失败')) : '自动更新'}</span>
            <div className="topbar-controls">
                <JournalButton className="icon-button" aria-label={labelText('刷新数据')} disabled={loading} onClick={refresh}><RefreshCw size={15} className={loading ? 'spin' : ''} /></JournalButton>
                <ThemeToggle />
            </div>
        </div>
    ), [error, hasLoaded, loading, online, refresh]);

    const overviewAside = useMemo(
        () => <FeeSummary total={feeTotal} scope={labelText('费用估算')} covered={overviewCovered} compact />,
        [feeTotal, overviewCovered],
    );


    return <FirstJournalDay.Provider value={calendar.coverage.reduce((day,r)=>r.start<day?r.start:day,calendar.days[0]?.day||today)}><div className={'app-shell public-journal ' + (page === 'journal' ? 'journal-screen' : 'usage-screen')}>
        <ScrollbarVisibility/>
        <a className="skip-link" href="#main-content">{labelText('跳到主要内容')}</a>
        <nav className="mobile-nav" aria-label={labelText('主导航')}>
            {NAV_ITEMS.map(({ id, label, Icon }) => (
                <JournalButton key={id} aria-current={selectedNav === id ? 'page' : undefined} className={selectedNav === id ? 'active' : ''} onClick={() => selectNav(id)}><Icon size={17} />{label}</JournalButton>
            ))}
        </nav>
        <aside className="sidebar">
            <Link href="/" prefetch={false} className="brand"><span className="brand-icon"><Command size={20} /></span><span>Codex<span className="brand-light"> 手账</span></span></Link>
            <div className="space-label">公开空间</div>
            <nav aria-label={labelText('主导航')}>
                {NAV_ITEMS.map(({ id, label, Icon }) => (
                    <JournalButton key={id} aria-current={selectedNav === id ? 'page' : undefined} className={'nav-item ' + (selectedNav === id ? 'active' : '')} onClick={() => selectNav(id)}><Icon size={17} />{label}{selectedNav === id && <span className="nav-dot" />}</JournalButton>
                ))}
            </nav>
            <div className="sidebar-projects">
                <div className="space-label">最近用量 <span>Token</span></div>
                {recentDays.map((n, i) => (
                    <JournalButton
                        key={n.day}
                        title={`${n.day} · ${number.format(n.tokens)} Token`}
                        className={'project-link ' + ((page === 'usage' ? usageDetailDay === n.day : date === n.day) ? 'chosen' : '')}
                        onClick={() => selectRecentDay(n.day)}
                    >
                        <i className={'project-dot pd-' + i % 6} />
                        <span className="recent-amount"><time>{n.day.slice(5).replace('-', '/')}</time><b>{formatTokens(n.tokens)}</b></span>
                    </JournalButton>
                ))}
                {hasLoaded && !recentDays.length && <p className="sidebar-hint">同步后，最近用量会出现在这里。</p>}
            </div>
        </aside>
        <div className="main-shell">
            <main id="main-content" tabIndex={-1}>
                {error && <Alert className="error-banner">{error}<JournalButton onClick={refresh}>{labelText('重试')}</JournalButton></Alert>}
                <span className="sr-only" role="status">{loading ? labelText('正在加载记录') : ''}</span>
                {page === 'usage'
                    ? <PublicTokenOverview initialDetailDay={initialLocation.detailDay} actions={refreshControls} days={calendar.days} loading={!hasLoaded && loading} today={today} clientNavigation={hydrated} />
                    : <>
                        <JournalPageHeading title={labelText('探索总览')} actions={refreshControls} />
                        <div className="overview-range">
                            <OverviewStats
                                loading={loading && !hasLoaded}
                                tokens={overviewTotal}
                                activeDays={activeDays}
                                tasks={overviewCounts?.tasks ?? '—'}
                                projects={overviewCounts?.projects ?? '—'}
                                tasksIncomplete={tasksIncomplete}
                                projectsIncomplete={projectsIncomplete}
                                isCovered={overviewCovered}
                                approximate={approximate}
                                aside={overviewAside}
                            />
                        </div>
                        <div className="home-dashboard">
                            <ActivityPanel
                                pending={!hasLoaded && loading}
                                approximate={approximate}
                                points={calendar.days}
                                coverage={calendar.coverage}
                                years={years}
                                today={today}
                                selected={date}
                                extent={viewingCurrentYear ? activityExtent : 'all'}
                                onExtentChange={changeActivityExtent}
                                onSelect={handleActivitySelect}
                                onYear={jumpToActivityYear}
                                onInspect={inspectOverview} dateLabel="用量日期" detailTarget="public-day-details" detailLabel="查看当日用量"
                            />
                            <section className="journal-section">
                                <div className="journal-columns journal-reading-layout">
                                    <Card className="panel note-panel" id="public-day-details" tabIndex={-1} aria-label={date + (breakdown === 'models' ? ' 模型用量' : ' 用量构成')} data-refreshing={hasLoaded && calendarLoading ? 'true' : undefined}>
                                        <div className="note-panel-top">
                                            <div ref={breakdownTrackRef} className="day-views sliding-track" role="group" aria-label="每日用量明细">
                                                <button type="button" aria-pressed={breakdown==='models'} onClick={showModels}>分模型</button>
                                                <button type="button" aria-pressed={breakdown==='usage'} onClick={showUsage}>{labelText('用量构成')}</button>
                                            </div>
                                        </div>
                                        <div className={'note-reading panel-reveal ' + (showSummary ? 'day-usage' : 'model-usage')} key={date + breakdown} tabIndex={0} role="region" aria-label={showSummary ? '当日用量构成和估算费用' : '分模型用量和估算费用'}>
                                            {showSummary && selectedDay ? <DailyUsage entry={selectedDay} missingModels={breakdown === 'models'}/> : selectedDay?.tokens && selectedDay.models?.length ? <table>
                                                <caption className="sr-only">{date} 模型用量和预估费用</caption>
                                                <thead><tr><th scope="col">{labelText('模型')}</th><th scope="col">{labelText('Token 用量')}</th><th scope="col">费用（元）</th></tr></thead>
                                                <tbody>{selectedDay.models.map(m => <tr key={m.name}>
                                                    <th scope="row" title={m.name}>{m.name}
                                                        <span className="model-track" aria-hidden="true"><i style={{width: (100*m.tokens/(selectedDay.tokens||1))+'%'}} /></span>
                                                    </th>
                                                    <td>{number.format(m.tokens)}</td>
                                                    <td>{m.tokens>0 && m.unpricedTokens===m.tokens ? '—' : <>
                                                        {m.tokens===0 ? moneyUnit+'0.00' : yuan(modelAmount(m))}

                                                    </>}</td>
                                                </tr>)}</tbody>
                                                <tfoot><tr><th scope="row">合计</th><td>{number.format(selectedDay.tokens)}</td>
                                                    <td>{selectedDay.tokens===0 ? moneyUnit+'0.00' : selectedDay.billing?.pricedTokens ? yuan(pricedCount(selectedDay.billing) ? amountOf(selectedDay.billing) : null) : '—'}
                                                    </td></tr></tfoot>
                                            </table> : <p className="empty-note">{emptyUsage}</p>}
                                        </div>
                                    </Card>
                                </div>
                            </section>
                        </div>
                    </>}
            </main>
        </div>
    </div></FirstJournalDay.Provider>;
}
