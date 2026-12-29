'use client';
import {labelText,language} from '../lib/locale';
import {amountOf,modelAmount,pricedCount,useCny,unit as moneyUnit,currency,unitsPerUsd} from '../lib/presentation';
import {timeZone} from '../lib/preferences';
import {createContext,useContext} from 'react';
import { JournalButton, JournalSelect, JournalTabs } from './journal-controls';
import { journalLocation } from '../lib/journal-location';
import { Card } from './ui/card';
import { ReportPlot, exact, formatTokens, useIsomorphicLayoutEffect, type ReportPoint } from './journal-charts';
export { HourlyChart, formatTokens } from './journal-charts';
import { Activity as ReactActivity, memo, lazy, Suspense, startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Activity, ArrowDownLeft, ArrowUpRight, BookOpen, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Database, Folder, LayoutGrid, Moon, Sun, Terminal, Zap } from 'lucide-react';

export type JournalTheme = 'dark' | 'light';
export const JOURNAL_THEME_KEY = 'codex-journal:theme';
const themeListeners = new Set<() => void>();

function readDomTheme(): JournalTheme {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

function readStoredTheme(): JournalTheme | null {
    try {
        const value = window.localStorage.getItem(JOURNAL_THEME_KEY);
        return value === 'light' || value === 'dark' ? value : null;
    } catch {
        return null;
    }
}

let themeSwitchRaf = 0;

export function applyJournalTheme(next: JournalTheme, persist = true) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const changed = readDomTheme() !== next || !root.classList.contains(next);
    if (changed) {
        root.classList.add('theme-switching');
        root.classList.toggle('dark', next === 'dark');
        root.classList.toggle('light', next === 'light');
        root.style.colorScheme = next;
        const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
        if (meta) meta.content = next;
        void root.offsetWidth;
        window.cancelAnimationFrame(themeSwitchRaf);
        themeSwitchRaf = window.requestAnimationFrame(() => {
            root.classList.remove('theme-switching');
        });
    }
    if (persist) {
        try {
            window.localStorage.setItem(JOURNAL_THEME_KEY, next);
        } catch { /* Restricted storage keeps the theme for the current session. */ }
    }
    for (const listener of themeListeners) listener();
}

function subscribeTheme(listener: () => void) {
    themeListeners.add(listener);
    if (typeof window === 'undefined') return () => { themeListeners.delete(listener); };
    const onStorage = (event: StorageEvent) => {
        if (event.key !== null && event.key !== JOURNAL_THEME_KEY) return;
        const next: JournalTheme = event.newValue === 'light' ? 'light' : 'dark';
        applyJournalTheme(next, false);
    };
    window.addEventListener('storage', onStorage);
    return () => {
        themeListeners.delete(listener);
        window.removeEventListener('storage', onStorage);
    };
}

export function useJournalTheme(): JournalTheme {
    return useSyncExternalStore(subscribeTheme, readDomTheme, () => 'dark');
}

export const ThemeToggle = memo(function ThemeToggle() {
    const theme = useJournalTheme();
    useEffect(() => {
        const stored = readStoredTheme();
        if (stored && stored !== readDomTheme()) applyJournalTheme(stored, false);
    }, []);
    const next: JournalTheme = theme === 'dark' ? 'light' : 'dark';
    const label = labelText(next === 'light' ? '切换到浅色模式' : '切换到深色模式');
    return (
        <JournalButton
            className="icon-button theme-toggle"
            aria-label={label}
            title={label}
            onClick={() => applyJournalTheme(next)}
        >
            <Sun size={15} className="theme-icon theme-icon-sun" aria-hidden="true" />
            <Moon size={15} className="theme-icon theme-icon-moon" aria-hidden="true" />
        </JournalButton>
    );
});

export function ScrollbarVisibility() {
    useEffect(() => {
        const scrollbars = new Map<Element, { fade: Animation; idleTimer: number }>();
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        const forcedColors = window.matchMedia('(forced-colors: active)');

        function showScrollbar(event: Event) {
            const target = event.target === document ? document.scrollingElement : event.target;
            if (!(target instanceof Element) || forcedColors.matches || target.classList.contains('daily-timeline-scroll')) return;

            let scrollbar = scrollbars.get(target);
            if (!scrollbar) {
                const fade = target.animate(
                    [{ '--scrollbar-opacity': '0' }, { '--scrollbar-opacity': '1' }],
                    { duration: reducedMotion.matches ? 1 : 180, easing: 'ease-in-out', fill: 'both' },
                );
                fade.onfinish = () => {
                    if (fade.playbackRate < 0 && fade.playState === 'finished') {
                        fade.cancel();
                        scrollbars.delete(target);
                    }
                };
                scrollbar = { fade, idleTimer: 0 };
                scrollbars.set(target, scrollbar);
            } else {
                window.clearTimeout(scrollbar.idleTimer);
                // Reverse the same animation to preserve opacity when scrolling resumes.
                if (scrollbar.fade.playbackRate < 0) scrollbar.fade.reverse();
            }
            const { fade } = scrollbar;
            scrollbar.idleTimer = window.setTimeout(() => fade.reverse(), 650);
        }

        document.addEventListener('scroll', showScrollbar, { capture: true, passive: true });
        return () => {
            document.removeEventListener('scroll', showScrollbar, true);
            for (const { fade, idleTimer } of scrollbars.values()) {
                window.clearTimeout(idleTimer);
                fade.cancel();
            }
        };
    }, []);

    return null;
}

type Coverage = {
    start: string;
    end: string;
};
type Point = {
    day: string;
    tokens: number;
};

// Module-level formatters and BigInt constants avoid per-cell allocations during renders.
const hkDateTime = new Intl.DateTimeFormat(language, {
    timeZone: timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
});
const BIG_0 = BigInt(0);
const BIG_100 = BigInt(100);
const BIG_5E9 = BigInt(5000000000);
const BIG_1E10 = BigInt(10000000000);

function ChartLoading() { return <div className="chart-loading" aria-busy="true" aria-label="图表" />; }

export function useSlidingIndicator(activeKey: string | number | boolean) {
    const ref = useRef<HTMLDivElement>(null);
    useIsomorphicLayoutEffect(() => {
        const node = ref.current;
        if (!node) return;
        let raf = 0;
        let cancelled = false;
        let lastRect = '';
        const measure = () => {
            if (cancelled) return;
            const active = node.querySelector<HTMLElement>('[aria-pressed="true"], [aria-current="page"], [data-state="active"]');
            if (!active || active.offsetWidth === 0) {
                lastRect = '';
                delete node.dataset.pillReady;
                delete node.dataset.pillAnimate;
                return;
            }
            const rect = `${active.offsetLeft},${active.offsetTop},${active.offsetWidth},${active.offsetHeight}`;
            if (rect !== lastRect) {
                lastRect = rect;
                node.style.setProperty('--pill-x', active.offsetLeft + 'px');
                node.style.setProperty('--pill-y', active.offsetTop + 'px');
                node.style.setProperty('--pill-w', active.offsetWidth + 'px');
                node.style.setProperty('--pill-h', active.offsetHeight + 'px');
            }
            if (!node.dataset.pillReady) {
                node.dataset.pillReady = 'true';
                raf = requestAnimationFrame(() => {
                    if (!cancelled && node.isConnected) node.dataset.pillAnimate = 'true';
                });
            }
        };
        measure();
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
        observer?.observe(node);
        document.fonts?.ready.then(measure).catch(() => {});
        return () => {
            cancelled = true;
            cancelAnimationFrame(raf);
            observer?.disconnect();
        };
    }, [activeKey]);
    return ref;
}

export const FeeTrend = memo(function FeeTrend({points,pending=false,subtitle}:{
 points:(Pick<FeeTotal,'cnyPico'|'cnyTokens'|'pricedTokens'|'unpricedTokens'>&{day:string})[] | (Pick<FeeTotal,'cnyPico'>&{day:string})[];
 pending?:boolean;currency?:'USD'|'CNY';subtitle?:string;
}) {
 const [cumulative,setCumulative]=useState(false);
 const modeTrackRef = useSlidingIndicator(cumulative);
 const series=useMemo(()=>{
    let running=BIG_0,hasAmount=false;
    const result: ReportPoint[]=[];
    for(const p of points){
        const isTokenFee='pricedTokens' in p;
        const known=!isTokenFee||pricedCount(p)>0||(p.pricedTokens===0&&p.unpricedTokens===0);
        const daily=amountOf(p);
        running+=BigInt(daily);
        hasAmount ||= known;
        const amount=cumulative?String(running):daily;
        const priced=cumulative?hasAmount:known;
        const label=priced?moneyUnit+feeMoney(amount):'—';
        result.push({day:p.day,value:priced?Number(amount)/1e12:null,label});
    }
    return result;
 },[points,cumulative]);
 return <Card className="usage-trend-panel fee-trend">
   <div className="usage-panel-heading"><div><h2>费用趋势</h2>{subtitle && <p>{subtitle}</p>}</div>
     <div ref={modeTrackRef} className="usage-presets sliding-track" role="group" aria-label="费用趋势显示方式">
       <button type="button" aria-pressed={!cumulative} onClick={()=>setCumulative(false)}>{labelText('每日费用')}</button>
       <button type="button" aria-pressed={cumulative} onClick={()=>setCumulative(true)}>{labelText('累计费用')}</button>
     </div>
   </div>
   <div className="usage-trend-chart">{series.length?<ReportPlot points={series} name={cumulative?labelText('累计费用'):labelText('每日费用')} line={cumulative} currency className="fee-chart"/>:pending?<ChartLoading/>:<p className="empty-state">{labelText('此范围尚无记录')}</p>}</div>
 </Card>;
});

export const CumulativeChart = memo(function CumulativeChart(props: { points: { day: string; cumulative: number }[] }) {
    const series = useMemo(() => props.points.map(p => ({ day: p.day, value: p.cumulative, label: exact(p.cumulative) + ' Token' })), [props.points]);
    return <ReportPlot points={series} name={labelText('累计用量')} line className="journal-cumulative-chart" />;
});

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

export const JournalPageHeading = memo(function JournalPageHeading({ title, actions }: { title: string; actions?: ReactNode }) {
    return <header className="journal-page-heading"><h1>{title}</h1>{actions && <div className="heading-actions">{actions}</div>}</header>;
});

export function NoteLoading() {
    return <><div className="note-loading note-reading" role="status"><span className="sr-only">正在加载手记</span></div><div className="note-meta note-meta-loading" aria-hidden="true" /></>;
}

export function CatalogLoading({ toolbar = true }: { toolbar?: boolean }) {
    return <>
        {toolbar && <div className="usage-control-bar catalog-toolbar workspace-toolbar-loading" aria-hidden="true"><i className="placeholder-line" /></div>}
        <Card className="usage-detail-panel catalog-panel catalog-panel-loading" aria-busy="true">
            <span role="status" className="sr-only">{labelText('正在加载记录')}</span>
            <div className="workspace-placeholder-lines" aria-hidden="true">{[0, 1, 2, 3].map(row => <i className="placeholder-line" key={row} />)}</div>
        </Card>
    </>;
}

export function WorkspaceLoading({ title, actions, mode }: { title: string; actions?: ReactNode; mode: 'usage' | 'billing' | 'catalog' }) {
    const billing = mode === 'billing';
    return <section className={`usage-workspace ${billing ? 'billing-workspace' : mode === 'catalog' ? 'catalog-workspace' : ''}`} aria-label={title}>
        <JournalPageHeading title={title} actions={actions}/>
        {mode === 'catalog' ? <CatalogLoading /> : <>
            <span role="status" className="sr-only">{labelText('正在加载记录')}</span>
            <div className="usage-control-bar workspace-toolbar-loading" aria-hidden="true"><i className="placeholder-line" /></div>
            <div className={`usage-dashboard workspace-loading ${billing ? 'billing-report' : ''}`} aria-hidden="true">
                <div className="usage-kpis">
                    {Array.from({ length: billing ? 3 : 4 }, (_, i) => <Card className="usage-kpi" key={i}>
                        <div className="usage-kpi-label"><i className="placeholder-line" /></div>
                        <div className="usage-kpi-number"><strong>—</strong></div>
                    </Card>)}
                </div>
                <div className={`usage-analysis-row ${billing ? 'billing-analysis' : 'combined-analysis'}`}>
                    <Card className="usage-trend-panel"><div className="chart-loading" /></Card>
                    {billing && <Card className="usage-composition-panel"><div className="chart-loading" /></Card>}
                </div>
                <Card className={`usage-detail-panel ${billing ? 'fee-tasks' : ''}`}><div className="workspace-placeholder-lines"><i className="placeholder-line" /></div></Card>
            </div>
        </>}
    </section>;
}

export const RetainedPanel = memo(function RetainedPanel({ active, children }: { active: boolean; children: ReactNode }) {
    const [visited, setVisited] = useState(active);
    if (active && !visited) setVisited(true);
    return (visited || active) ? <ReactActivity mode={active ? 'visible' : 'hidden'}>{children}</ReactActivity> : null;
});

type ModelFee = {name:string;tokens:number;unpricedTokens:number;cnyPico:string|null;usdPico?:string};
export type FeeTotal = { modelFees?: ModelFee[]; daily?: (DailyPrice & {day:string})[] } & DailyPrice;
type DailyPrice = { usdPico: string; cnyPico: string; pricedTokens: number; unpricedTokens: number; cnyTokens: number };

export const FxNotice = memo(function FxNotice({ fx }: { fx?: import('../lib/live-fx').LiveFx }) {
    const asOf = fx?.asOf;
    const formattedAsOf = useMemo(() => {
        const timestamp = asOf ? Date.parse(asOf) : NaN;
        return Number.isFinite(timestamp) ? hkDateTime.format(timestamp) : '—';
    }, [asOf]);
    if(!useCny)return <p className="muted-copy fee-fx-notice">1 USD = {unitsPerUsd} {currency}</p>;
    return (
        <p className="muted-copy fee-fx-notice">
            {fx?.rate
                ? <>自动汇率 · 1 USD = {fx.rate} CNY · 报价 {formattedAsOf}（{timeZone}） · {fx.provider === 'exchangerate-api.com' ? '备用源 · 每日参考价' : fx.kind === 'live' ? '约15分钟延迟' : fx.marketSession === 'weekend' ? '休市，使用最近参考价' : '最新每日参考价'}{fx.stale ? ' · 更新暂不可用，沿用上次报价' : ''}</>
                : <>自动汇率暂不可用，人民币金额等待更新</>}
            {' · '}
            <a href={fx?.provider === 'exchangerate-api.com' ? 'https://www.exchangerate-api.com' : 'https://exchangerate.dev'} target="_blank" rel="noreferrer">
                {fx?.provider === 'exchangerate-api.com' ? 'Rates By Exchange Rate API' : '汇率来源：exchangerate.dev'}
            </a>
            {' · 人民币按当前汇率折算。'}
        </p>
    );
});

export function feeMoney(pico: string) {
    const n = BigInt(pico);
    if (n > BIG_0 && n < BIG_1E10) return '<0.01';
    const c = (n + BIG_5E9) / BIG_1E10;
    return exact(c / BIG_100) + '.' + String(c % BIG_100).padStart(2, '0');
}

export const FeeSummary = memo(function FeeSummary({ total, scope, covered = true, compact = false }: { cnyOnly?: boolean; total: FeeTotal; scope: string; covered?: boolean; compact?: boolean }) {
    const all = total.pricedTokens + total.unpricedTokens;
    const zero = covered && all === 0;
    return (
        <Card className={'panel fee-summary ' + (compact ? 'fee-compact ' : '') + 'fee-amounts-only fee-cny-only'} aria-label="费用估算汇总">
            <div><span className="tiny-label">{compact ? labelText('预估费用') : scope}</span><strong className="mono">{pricedCount(total) > 0 || zero ? moneyUnit + feeMoney(amountOf(total)) : '—'}</strong></div>
        </Card>
    );
});

// These helpers operate on calendar dates, already converted to the journal's time zone.
const date = (day: string) => new Date(day + 'T00:00:00Z');
const key = (d: Date) => d.toISOString().slice(0, 10);
const add = (s: string, n: number) => { const d = date(s); d.setUTCDate(d.getUTCDate() + n); return key(d); };
const monday = (s: string) => add(s, -((date(s).getUTCDay() + 6) % 7));
const between = (a: string, b: string) => {
    const out: string[] = [];
    for (let s = a; s <= b; s = add(s, 1)) out.push(s);
    return out;
};

export const usageColor = (n: number, max: number) => n <= 0
    ? 'var(--heat0)'
    : `color-mix(in srgb, var(--heat0), var(--heat4) ${16 + Math.sqrt(Math.min(1, n / Math.max(1, max))) * 84}%)`;
const covered = (d: string, ranges: Coverage[]) => ranges.some(r => r.start <= d && d <= r.end);

export function coverageStatus(start: string, end: string, today: string, ranges: Coverage[]): 'full' | 'partial' | 'none' {
    const last = end < today ? end : today;
    if (start > last) return 'none';
    const days = between(start, last);
    const count = days.filter(d => covered(d, ranges)).length;
    return count === 0 ? 'none' : count === days.length ? 'full' : 'partial';
}

export function coverageLabel(ranges: Coverage[]): string {
    if (!ranges.length) return labelText('暂无覆盖记录');
    const sorted = ranges.filter(r => r.start && r.end && r.start <= r.end).slice().sort((a, b) => a.start.localeCompare(b.start));
    const merged: Coverage[] = [];
    for (const r of sorted) {
        const last = merged.at(-1);
        if (last && r.start <= add(last.end, 1)) last.end = last.end > r.end ? last.end : r.end;
        else merged.push({ ...r });
    }
    return merged.length ? '覆盖 ' + merged.map(r => `${r.start} — ${r.end}`).join('；') : labelText('暂无覆盖记录');
}

export type OverviewRange = 'period' | 'recent' | 'year' | 'all';
export type ActivityExtent = 'year' | 'all';
const activityRangeItems: { value: ActivityExtent; label: string }[] = [
    { value: 'year', label: labelText('今年') },
    { value: 'all', label: labelText('全部') },
];

export const OverviewStats = memo(function OverviewStats({ tokens, activeDays, tasks, projects, tasksIncomplete = false, projectsIncomplete = false, isCovered, loading = false, aside }: {
    tokens: number;
    activeDays: number;
    tasks: number | string;
    projects: number | string;
    tasksIncomplete?: boolean;
    projectsIncomplete?: boolean;
    isCovered: boolean;
    loading?: boolean;
    coverageState?: 'full' | 'partial' | 'none';
    approximate?: boolean;
    aside?: ReactNode;
}) {
    const cards = useMemo(() => [
        { label: labelText('Token 总用量'), value: formatTokens(tokens), unit: 'Token', detail: exact(tokens) + ' Token · 输入 + 输出', Icon: Zap },
        { label: labelText('活跃天数'), value: activeDays, unit: labelText('天'), detail: '所选范围内有使用记录的天数', Icon: CalendarDays },
        { label: '活动单元', value: tasks, unit: '个', detail: '会话记录与按日聚合记录去重' + (tasksIncomplete ? ' · 有历史记录缺少活动信息' : ''), Icon: Terminal },
        { label: '参与的项目', value: projects, unit: '个项目', detail: '活动涉及的项目' + (projectsIncomplete ? ' · 有历史记录缺少项目信息' : ''), Icon: Folder },
    ], [tokens, activeDays, tasks, projects, tasksIncomplete, projectsIncomplete]);
    return (
        <section className="overview-summary" aria-label="所选范围统计" aria-busy={loading} data-loading={loading || undefined}>
            <div className={'overview-content' + (aside ? ' with-aside' : '')}>
                <div className="stats-grid">
                    {cards.map(({ label, value, unit, detail, Icon }, i) => (
                        <Card className={'stat overview-stat overview-stat-' + i} key={label} title={isCovered ? detail : loading ? '—' : '该范围暂无记录'}>
                            <div className="stat-top"><span>{label}</span><Icon size={17} /></div>
                            <div className="stat-number"><b className="stat-value">{isCovered ? value : '—'}</b>{i !== 0 && <span>{unit}</span>}</div>
                        </Card>
                    ))}
                </div>
                {aside && <aside className="overview-billing" aria-label="所选范围费用">{aside}</aside>}
            </div>
        </section>
    );
});

function heatTokens(day: string, first: string, today: string, totals: Map<string, number>, approximate: boolean, coverage: Coverage[]) {
    if (day >= first && day <= today) return totals.get(day) ?? (!approximate && covered(day, coverage) ? 0 : undefined);
}
const heatLabel = (day: string, tokens: number | undefined) => `${day} · ${tokens === undefined ? labelText('暂无记录') : exact(tokens) + ' Token'}`;

const HeatWeek = memo(function HeatWeek({ week, first, today, totals, approximate, coverage, max, selected, activeDay }: {
    week: string[]; first: string; today: string; totals: Map<string, number>; approximate: boolean; coverage: Coverage[];
    max: number; selected?: string; activeDay?: string;
}) {
    return (
        <div className="activity-week">
            {week.map(day => {
                const available = day >= first && day <= today;
                const tokens = heatTokens(day, first, today, totals, approximate, coverage);
                const label = heatLabel(day, tokens);
                return (
                    <button
                        type="button"
                        key={day}
                        data-day={day}
                        className={`activity-cell continuous-usage ${tokens === undefined ? 'no-coverage' : ''} ${selected === day ? 'selected' : ''} ${!available ? 'muted-day' : ''}`}
                        tabIndex={day === activeDay ? 0 : -1}
                        aria-pressed={day === selected}
                        disabled={!available}
                        style={{ background: usageColor(tokens ?? 0, max) }}
                        title={label}
                        aria-label={label}
                    />
                );
            })}
        </div>
    );
});

// Fixed script source. Only numeric positions from the adjacent DOM nodes are read.
const initialHeatScroll = "(()=>{const n=document.currentScript.previousElementSibling;if(n.scrollWidth<=n.clientWidth)return;const w=n.querySelector('.activity-weeks')?.children[Number(n.dataset.selectedIndex)];if(w){const max=n.scrollWidth-n.clientWidth;const target=w.getBoundingClientRect().left-n.getBoundingClientRect().left+n.scrollLeft-(n.clientWidth-w.clientWidth)/2;n.scrollLeft=Math.max(0,Math.min(max,target));const p=n.parentElement;if(p){if(n.scrollLeft>4)p.dataset.fadeLeft='true';if(n.scrollLeft<max-4)p.dataset.fadeRight='true';}}})()";
// Keep the SSR position and later interactions on the same container-sized columns.
function timelineStep(node: HTMLDivElement) {
    return node.querySelector('[data-trend-day]')?.getBoundingClientRect().width || 1;
}
function timelineOffset(node: HTMLDivElement, index: number) {
    const left = (index + .5) * timelineStep(node) - node.clientWidth / 2;
    return Math.max(0, Math.min(node.scrollWidth - node.clientWidth, left));
}
const initialTimelineScroll = "(()=>{const n=document.currentScript.previousElementSibling,b=n.querySelector('[data-trend-day]');if(b)n.scrollLeft=(Number(n.dataset.selectedIndex)+.5)*b.getBoundingClientRect().width-n.clientWidth/2})()";

// Crossing a row of dates should warm only the one the pointer rests on.
// Clicks and keyboard selection continue to load the chosen day immediately.
function useDayHover(selected: string, prefetch?: (day: string) => void) {
    const timer = useRef<number | undefined>(undefined);
    const cancel = useCallback(() => {
        window.clearTimeout(timer.current);
        timer.current = undefined;
    }, []);
    useEffect(() => cancel, [cancel, prefetch, selected]);
    return useCallback((day?: string) => {
        cancel();
        if (!prefetch || !day || day === selected) return;
        timer.current = window.setTimeout(() => {
            timer.current = undefined;
            if (document.visibilityState === 'visible' && navigator.onLine !== false) prefetch(day);
        }, 140);
    }, [cancel, prefetch, selected]);
}

export const ActivityPanel = memo(function ActivityPanel({ pending = false, points, trendPoints = points, coverage, years, today, selected, onSelect, onYear, extent, onExtentChange, onPrefetchDay, approximate = false, onInspect, dateLabel, detailTarget, detailLabel }: {
    points: Point[];
    pending?: boolean;
    trendPoints?: Point[];
    detailTarget?: string;
    detailLabel?: string;
    coverage: Coverage[];
    approximate?: boolean;
    years: number[];
    today: string;
    selected: string;
    onSelect: (day: string) => void;
    onYear: (year: number) => void;
    extent: ActivityExtent;
    onExtentChange: (extent: ActivityExtent) => void;
    onPrefetchDay?: (day: string) => void;
    onInspect: (day: string) => void;
    dateLabel: string;
}) {
    const [focusState, setFocusState] = useState({ anchor: selected, day: selected });
    const focusDay = focusState.anchor === selected ? focusState.day : selected;
    const setFocusDay = useCallback((day: string) => setFocusState({ anchor: selected, day }), [selected]);
    const heatWrap = useRef<HTMLDivElement>(null);
    const heatScroll = useRef<HTMLDivElement>(null);
    const heatHoverRef = useRef<HTMLSpanElement>(null);
    const heatFadeRaf = useRef(0);
    const syncHeatFade = useCallback(() => {
        const node = heatScroll.current;
        const wrap = heatWrap.current;
        if (!node || !wrap) return;
        const max = Math.max(0, node.scrollWidth - node.clientWidth);
        if (max > 4 && node.scrollLeft > 4) wrap.dataset.fadeLeft = 'true';
        else delete wrap.dataset.fadeLeft;
        if (max > 4 && node.scrollLeft < max - 4) wrap.dataset.fadeRight = 'true';
        else delete wrap.dataset.fadeRight;
    }, []);
    const scheduleHeatFade = useCallback(() => {
        if (heatFadeRaf.current) return;
        heatFadeRaf.current = requestAnimationFrame(() => {
            heatFadeRaf.current = 0;
            syncHeatFade();
        });
    }, [syncHeatFade]);
    useEffect(() => () => {
        if (heatFadeRaf.current) cancelAnimationFrame(heatFadeRaf.current);
    }, []);
    const hoverDay = useDayHover(selected, onPrefetchDay);
    const currentYear = today.slice(0, 4);
    const selectedYear = Number(selected.slice(0, 4));
    const yearStart = `${currentYear}-01-01`;
    const allTime = extent === 'all';
    const first = useMemo(() => {
        if (!allTime) return yearStart;
        let earliest = selected < today ? selected : today;
        for (const range of coverage) if (range.start < earliest) earliest = range.start;
        for (const point of points) if (point.day < earliest) earliest = point.day;
        return `${earliest.slice(0, 4)}-01-01`;
    }, [allTime, coverage, points, selected, today, yearStart]);
    const end = `${currentYear}-12-31`;
    const start = useMemo(() => monday(first), [first]);
    const last = useMemo(() => add(monday(end), 6), [end]);

    const totals = useMemo(() => new Map(points.map(p => [p.day, p.tokens])), [points]);
    const weeks = useMemo(() => {
        const days = between(start, last);
        return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
    }, [start, last]);
    const selectedColumn = Math.max(0, weeks.findIndex(week => week.includes(selected >= first && selected <= today ? selected : today)));
    useIsomorphicLayoutEffect(() => {
        const node = heatScroll.current;
        if (!node) return;
        const reveal = () => {
            if (node.scrollWidth > node.clientWidth) {
                const week = node.querySelector('.activity-weeks')?.children[selectedColumn];
                if (week) {
                    const max = node.scrollWidth - node.clientWidth;
                    const left = week.getBoundingClientRect().left - node.getBoundingClientRect().left;
                    const target = node.scrollLeft + left - (node.clientWidth - week.clientWidth) / 2;
                    node.scrollLeft = Math.max(0, Math.min(max, target));
                }
            }
            syncHeatFade();
        };
        reveal();
        const observer = new ResizeObserver(reveal);
        observer.observe(node);
        return () => observer.disconnect();
    }, [selectedColumn, start, last, pending, syncHeatFade]);
    const weekColumns = `repeat(${weeks.length},minmax(0,1fr))`;
    const monthLabels = useMemo(() => {
        const raw = weeks.map((week, i) => {
            const monthStart = week.find(d => d.slice(8) === '01' && d >= first && d <= end);
            const month = monthStart ?? (i === 0 ? first : undefined);
            return month && (allTime && month.slice(5, 7) === '01'
                ? `${month.slice(0, 4)}年`
                : `${Number(month.slice(5, 7))}月`);
        });
        let lastIndex = -99;
        let lastWasYear = false;
        return raw.map((label, i) => {
            if (!label) return undefined;
            const minGap = lastWasYear ? 3 : 2;
            if (i - lastIndex < minGap) return undefined;
            lastIndex = i;
            lastWasYear = label.endsWith('年');
            return label;
        });
    }, [weeks, first, end, allTime]);

    const { total, max, activeDays, visibleCount } = useMemo(() => {
        let sum = 0, peakVal = 1, active = 0, count = 0;
        for (const p of points) {
            if (p.day >= first && p.day <= today) {
                count++;
                sum += p.tokens;
                if (p.tokens > peakVal) peakVal = p.tokens;
                if (p.tokens > 0) active++;
            }
        }
        return { total: sum, max: peakVal, activeDays: active, visibleCount: count };
    }, [first, points, today]);

    const trend = useMemo(() => activeUsageDays(trendPoints, today), [trendPoints, today]);
    const { trendTotals, peak } = useMemo(() => {
        const map = new Map<string, number>();
        let peakVal = 0;
        for (const p of trend) {
            map.set(p.day, p.tokens);
            if (p.tokens > peakVal) peakVal = p.tokens;
        }
        return { trendTotals: map, peak: peakVal };
    }, [trend]);

    const hasCoverage = useMemo(
        () => visibleCount > 0 || coverage.some(r => r.start <= today && r.end >= first),
        [visibleCount, coverage, today, first],
    );
    const yearOptions = useMemo(
        () => [...new Set([...years, selectedYear, Number(currentYear)])].sort((a, b) => b - a),
        [years, selectedYear, currentYear],
    );

    const inRange = (day: string) => day >= first && day <= today;
    const activeDay = inRange(focusDay) ? focusDay : inRange(selected) ? selected : first;
    const rangeLabel = allTime ? labelText('全部') : labelText('今年');

    const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const step: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };
        if (!(event.key in step)) return;
        event.preventDefault();
        const next = add(activeDay, step[event.key]);
        if (!inRange(next)) return;
        setFocusDay(next);
        event.currentTarget.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
    };

    // Explicit zero days stay out of the active-day timeline but remain
    // distinguishable from missing coverage in the selected-day caption.
    const selectedTrendTokens = trendTotals.get(selected) ?? (totals.get(selected) === 0 ? 0 : undefined);
    const selectedTrendKnown = selectedTrendTokens !== undefined || (!approximate && covered(selected, coverage));

    return (
        <>
            <Card className="panel annual-panel activity-panel heatmap-card">
                <div className="panel-top">
                    <div className="panel-title"><Activity size={17} /><h2>{labelText('活跃日历')}</h2></div>
                    {yearOptions.length > 1 && <JournalTabs value={extent} onChange={onExtentChange} label="热力图范围" panelId="journal-heat-panel" items={activityRangeItems} />}
                    <div className="activity-controls">
                        {detailTarget && detailLabel && <div className="day-detail-link quick-reading">
                            <JournalButton className="button" aria-controls={detailTarget} onClick={() => {
                                const target = document.getElementById(detailTarget);
                                if (!target) return;
                                const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                                target.scrollIntoView({ block: 'start', behavior: reduced ? 'instant' : 'smooth' });
                                target.focus({ preventScroll: true });
                            }}>{detailLabel}</JournalButton>
                        </div>}
                        {yearOptions.length > 1 && <span className="year-jump">定位年份</span>}
                        {yearOptions.length === 1 ? <span className="year-jump current-year">{selectedYear} 年</span> :
                        <JournalSelect className="year-select" aria-label="选择年份" value={selectedYear} onChange={e => onYear(Number(e.target.value))}>
                            {yearOptions.map(y => <option key={y}>{y}</option>)}
                        </JournalSelect>}
                    </div>
                </div>

                <div ref={heatWrap} id="journal-heat-panel" role={yearOptions.length > 1 ? "tabpanel" : "region"} tabIndex={0} aria-label={rangeLabel + labelText('活跃日历')} className={'activity-heat ' + (allTime ? 'all-time' : 'full-year')}>
                    <div ref={heatScroll} className="activity-heat-scroll" data-selected-index={selectedColumn} onScroll={scheduleHeatFade}>
                        <div className="activity-heat-layout" style={{ '--activity-week-count': weeks.length } as CSSProperties}>
                            <div className="activity-months" style={{ gridTemplateColumns: weekColumns }}>
                                {monthLabels.map((label, i) => <span key={i}>{label}</span>)}
                            </div>
                            <div className="activity-grid" role="group" aria-label="活跃日历，使用方向键浏览日期，回车选择" onKeyDown={moveFocus}>
                                <div className="activity-weekdays">{weekdays.map((w, i) => <span key={w}>{i % 2 === 0 ? w : ''}</span>)}</div>
                                <div
                                    className="activity-weeks"
                                    style={{ gridTemplateColumns: weekColumns }}
                                    onPointerOver={event => {
                                        const target = event.target as HTMLElement;
                                        const day = target.dataset.day;
                                        hoverDay(event.pointerType !== 'touch' && day && inRange(day) ? day : undefined);
                                        if (heatHoverRef.current) {
                                            if (event.pointerType !== 'touch' && day && inRange(day)) {
                                                heatHoverRef.current.textContent = heatLabel(day, heatTokens(day, first, today, totals, approximate, coverage));
                                                heatHoverRef.current.dataset.active = 'true';
                                            } else {
                                                heatHoverRef.current.textContent = '';
                                                delete heatHoverRef.current.dataset.active;
                                            }
                                        }
                                    }}
                                    onPointerLeave={() => {
                                        hoverDay();
                                        if (heatHoverRef.current) {
                                            heatHoverRef.current.textContent = '';
                                            delete heatHoverRef.current.dataset.active;
                                        }
                                    }}
                                    onFocus={event => {
                                        const day = (event.target as HTMLElement).dataset.day;
                                        if (day) setFocusDay(day);
                                    }}
                                    onClick={event => {
                                        const day = (event.target as HTMLElement).dataset.day;
                                        if (day) {
                                            setFocusDay(day);
                                            onSelect(day);
                                        }
                                    }}
                                >
                                    {weeks.map((week, i) => pending
                                        ? <div className="activity-week" key={i}><i aria-hidden="true" className="pending-week" /></div>
                                        : <HeatWeek
                                            key={i}
                                            week={week}
                                            first={first}
                                            today={today}
                                            totals={totals}
                                            approximate={approximate}
                                            coverage={coverage}
                                            max={max}
                                            selected={week.includes(selected) ? selected : undefined}
                                            activeDay={week.includes(activeDay) ? activeDay : undefined}
                                        />)}
                                </div>
                            </div>
                        </div>
                    </div>
                    <script dangerouslySetInnerHTML={{ __html: initialHeatScroll }} />
                </div>

                {(!allTime || !hasCoverage) && <div className="activity-total">
                    <span>{hasCoverage ? <>{rangeLabel} <strong>{formatTokens(total)}</strong> Token · <strong>{activeDays}</strong> 个活跃日</> : pending ? '—' : '此范围尚无已同步记录'}</span>
                </div>}
                <div className="heatmap-footer">
                    <div className="daily-toolbar" role="group" aria-label="所选日期">
                        <ReadingDatePicker value={selected} today={today} onChange={onSelect} onPrefetchDay={onPrefetchDay} label={dateLabel}/>
                        <time className="sr-only" dateTime={selected}>{selected}</time>
                        <span className="day-weekday">星期{'日一二三四五六'[date(selected).getUTCDay()]}</span>
                        <JournalButton className="button jump-today" aria-label="回到今天" disabled={today===selected}
                            onPointerEnter={event => { if (event.pointerType !== 'touch') onPrefetchDay?.(today); }}
                            onFocus={() => onPrefetchDay?.(today)} onClick={() => onSelect(today)}><span>回到</span>{labelText('今天')}</JournalButton>
                    </div>
                    <div className="activity-legend">
                        <span><i className="no-coverage" />{labelText('暂无记录')}</span>
                        {!approximate && <span><i className="heat-0" />已同步 · 无用量</span>}
                        <span className="activity-scale">少<i className="activity-gradient" role="img" aria-label="用量连续渐变" />多</span>
                        <span ref={heatHoverRef} className="activity-hover-readout" aria-hidden="true" />
                        <span className="activity-focus-label" aria-hidden="true">{heatLabel(activeDay, heatTokens(activeDay, first, today, totals, approximate, coverage))}</span>
                    </div>
                    <JournalButton className="inspect-day" onClick={()=>onInspect(selected)}>{labelText('当日明细')}<ChevronRight size={14}/></JournalButton>
                </div>
            </Card>
            <Card className="panel activity-panel daily-trend-card" aria-label="全部日期用量趋势">
                <div className="panel-top">
                    <div className="panel-title"><Activity size={17} /><h2>每日用量</h2></div>
                </div>
                <div className="activity-trend">
                    <div className="chart-caption">
                        <strong aria-live="polite" aria-atomic="true">
                            <span className="sr-only">{selected} · </span>{selectedTrendKnown ? formatTokens(selectedTrendTokens ?? 0) + ' Token' : pending ? '—' : labelText('暂无记录')}
                        </strong>
                        <span>{pending ? '—' : '0 — ' + formatTokens(peak)} Token / 日</span>
                    </div>
                    {/* Reserve the footer before streaming the timeline. */}
                    <div className="trend-foot">
                        <span>{trend.length ? `${trend[0].day} — ${trend[trend.length - 1].day}` : pending ? '—' : '暂无用量'}</span>
                        <span>仅显示活跃日</span>
                    </div>
                    {pending ? <ChartLoading /> : <DailyTokenChart points={trend} selected={selected} onSelect={onSelect} onPrefetchDay={onPrefetchDay} />}
                </div>
            </Card>
        </>
    );
});

export function calendarSelectionDay(value: Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}
export const FirstJournalDay=createContext('2000-01-01');
export type DatePickerProps = { value: string; today: string; onChange: (day: string) => void; label: string; min?: string; max?: string; allowClear?: boolean };
const loadDatePicker = () => import('./journal-date-picker');
const LazyDatePicker = lazy(loadDatePicker);
export const JournalDatePicker = memo(function JournalDatePicker(props: DatePickerProps) {
    const start = useContext(FirstJournalDay);
    const [opened, setOpened] = useState(false);
    const trigger = (
        <JournalButton
            className="button journal-date-trigger"
            aria-label={props.value ? `${props.label}，${props.value.replaceAll('-', ' / ')}` : props.label}
            aria-haspopup="dialog"
            aria-busy={opened}
            onPointerEnter={() => { void loadDatePicker().catch(() => {}); }}
            onFocus={() => { void loadDatePicker().catch(() => {}); }}
            onClick={() => setOpened(true)}
        >
            <CalendarDays size={14} />
            <span>{props.value ? props.value.replaceAll('-', ' / ') : props.label}</span>
            <ChevronDown size={13} />
        </JournalButton>
    );
    return opened ? <Suspense fallback={trigger}><LazyDatePicker {...props} min={props.min && props.min>start?props.min:start} initialOpen /></Suspense> : trigger;
});

export const ReadingDatePicker = memo(function ReadingDatePicker({ value, today, onChange, onPrefetchDay, label = "阅读日期" }: {
    label?: string;
    value: string; today: string; onChange: (day: string) => void; onPrefetchDay?: (day: string) => void;
}) {
    const prevDay = value > useContext(FirstJournalDay) ? add(value, -1) : '';
    const nextDay = value < today ? add(value, 1) : '';
    return (
        <div className="reading-date-picker">
            <span>{label}</span>
            <JournalButton
                className="icon-button reading-day-step"
                aria-label={label===labelText('阅读日期')?"阅读前一天":"前一天"}
                disabled={!prevDay}
                onPointerEnter={() => { if (prevDay) onPrefetchDay?.(prevDay); }}
                onFocus={() => { if (prevDay) onPrefetchDay?.(prevDay); }}
                onClick={() => { if (prevDay) onChange(prevDay); }}
            >
                <ChevronLeft size={14} />
            </JournalButton>
            <JournalDatePicker value={value} today={today} onChange={onChange} label={label} />
            <JournalButton
                className="icon-button reading-day-step"
                aria-label={label===labelText('阅读日期')?"阅读后一天":"后一天"}
                disabled={!nextDay}
                onPointerEnter={() => { if (nextDay) onPrefetchDay?.(nextDay); }}
                onFocus={() => { if (nextDay) onPrefetchDay?.(nextDay); }}
                onClick={() => { if (nextDay) onChange(nextDay); }}
            >
                <ChevronRight size={14} />
            </JournalButton>
        </div>
    );
});

const calendarViewItems = [
    { value: 'month' as const, label: '月视图', icon: <LayoutGrid size={14} /> },
    { value: 'week' as const, label: '周视图', icon: <CalendarDays size={14} /> },
    { value: 'day' as const, label: '日视图', icon: <BookOpen size={14} /> },
];

export const CalendarNavigation = memo(function CalendarNavigation({ title, view, onChangeView, onPrevious, onNext, onToday, onDetail }: {
    title: string;
    view: 'month' | 'week' | 'day';
    onChangeView: (view: 'month' | 'week' | 'day') => void;
    onPrevious: () => void;
    onNext: () => void;
    onToday: () => void;
    onDetail: () => void;
}) {
    return (
        <div className="calendar-heading">
            <div className="calendar-title">
                <h2>{title}</h2>
                <span>{view === 'month' ? '每日 Token 用量 · 点击日期阅读手记' : view === 'week' ? '每周用量与手记' : '当天用量与探索记录'}</span>
            </div>
            <div className="calendar-view-switch">
                <JournalTabs value={view} onChange={onChangeView} onReselect={onChangeView} label="切换视图" panelId="journal-view-panel" items={calendarViewItems} />
            </div>
            <div className="date-nav">
                {view !== 'day' && <JournalButton className="button detail-button" onClick={onDetail}>查看当天</JournalButton>}
                <JournalButton className="icon-button" aria-label="上一时段" onClick={onPrevious}><ChevronLeft size={16} /></JournalButton>
                <JournalButton className="today-button" onClick={onToday}>{labelText('今天')}</JournalButton>
                <JournalButton className="icon-button" aria-label="下一时段" onClick={onNext}><ChevronRight size={16} /></JournalButton>
            </div>
        </div>
    );
});

export const MonthCalendar = memo(function MonthCalendar({ date: selected, today, points, coverage, noteDays, onSelect, onDetail, onPrefetchDay, approximate = false }: {
    date: string;
    today: string;
    points: Point[];
    coverage: Coverage[];
    approximate?: boolean;
    noteDays: string[];
    onSelect: (day: string) => void;
    onDetail: (day: string) => void;
    onPrefetchDay?: (day: string) => void;
}) {
    const [focusState, setFocusState] = useState({ anchor: selected, day: selected });
    const focusDay = focusState.anchor === selected ? focusState.day : selected;
    const setFocusDay = useCallback((day: string) => setFocusState({ anchor: selected, day }), [selected]);
    const hoverDay = useDayHover(selected, onPrefetchDay);

    const moveCalendarFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const current = event.target as HTMLElement;
        const day = current.closest<HTMLButtonElement>('[data-calendar-day]')?.dataset.calendarDay;
        if (!day) return;
        const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        let next = '';
        if (event.key in steps) next = add(day, steps[event.key]);
        else if (event.key === 'Home') next = monday(day);
        else if (event.key === 'End') next = add(monday(day), 6);
        else if (event.key === 'PageUp' || event.key === 'PageDown') {
            const d = date(day), wanted = d.getUTCDate();
            d.setUTCDate(1);
            d.setUTCMonth(d.getUTCMonth() + (event.key === 'PageUp' ? -1 : 1));
            const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
            d.setUTCDate(Math.min(wanted, lastDay));
            next = key(d);
        } else return;
        event.preventDefault();
        if (next > today) next = today;
        setFocusDay(next);
        onSelect(next);
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-calendar-day="${next}"]`)?.focus());
    };

    const month = selected.slice(0, 7);
    const calendarDays = useMemo(() => {
        const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
        const end = add(key(new Date(Date.UTC(y, m, 1))), -1);
        return between(monday(month + '-01'), add(monday(end), 6));
    }, [month]);
    const totals = useMemo(() => new Map(points.map(p => [p.day, p.tokens])), [points]);
    const notes = useMemo(() => new Set(noteDays), [noteDays]);
    const max = useMemo(() => {
        let peakVal = 1;
        for (const p of points) if (p.day.startsWith(month) && p.tokens > peakVal) peakVal = p.tokens;
        return peakVal;
    }, [points, month]);
    const activeFocusDay = focusDay <= today ? focusDay : today;

    return (
        <>
            <div className="calendar-weekdays">{weekdays.map(w => <span key={w}>周{w}</span>)}</div>
            <div
                className="calendar-grid intuitive-calendar"
                key={month}
                role="group"
                aria-label="月历，方向键移动，Home/End 定位周，PageUp/PageDown 换月"
                onKeyDown={moveCalendarFocus}
                onPointerOver={event => {
                    const day = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-calendar-day]')?.dataset.calendarDay;
                    hoverDay(event.pointerType !== 'touch' && day && day <= today ? day : undefined);
                }}
                onPointerLeave={() => hoverDay()}
            >
                {calendarDays.map(d => {
                    const n = totals.get(d) || 0;
                    const known = approximate ? totals.has(d) : covered(d, coverage);
                    const future = d > today;
                    return (
                        <JournalButton
                            key={d}
                            data-calendar-day={d}
                            tabIndex={d === activeFocusDay ? 0 : -1}
                            aria-pressed={selected === d}
                            aria-current={d === today ? 'date' : undefined}
                            onFocus={() => { setFocusDay(d); if (d <= today) onPrefetchDay?.(d); }}
                            className={`calendar-day ${!d.startsWith(month) ? 'outside' : ''} ${selected === d ? 'chosen' : ''} ${future ? 'future' : ''} ${!known && !future ? 'calendar-unknown' : ''}`}
                            onClick={() => onSelect(d)}
                            onDoubleClick={() => onDetail(d)}
                            disabled={future}
                            title={`${d} · ${future ? labelText('未来日期') : known ? exact(n) + ' Token' : labelText('暂无记录')}`}
                        >
                            <div className="day-top">
                                <span className={d === today ? 'is-today' : ''}>{Number(d.slice(8))}</span>
                                {notes.has(d) && <i className="note-dot" title="有手记" />}
                            </div>
                            <div className={'day-usage ' + (!known || future ? 'day-unknown' : '')}>{future ? '' : known ? formatTokens(n) : '—'}</div>
                            <div className="day-meter"><i style={{ width: `${n > 0 ? Math.max(4, Math.sqrt(n / max) * 100) : 0}%` }} /></div>
                            <span className="sr-only">{`${d} ${future ? labelText('未来日期') : known ? exact(n) + ' Token' : labelText('暂无记录')}${notes.has(d) ? '，有手记' : ''}`}</span>
                        </JournalButton>
                    );
                })}
            </div>
        </>
    );
});

export function activeUsageDays(points: Point[], today: string): Point[] {
    const totals = new Map<string, number>();
    for (const p of points) if (p.day <= today && Number.isFinite(p.tokens) && p.tokens > 0)
        totals.set(p.day, (totals.get(p.day) ?? 0) + p.tokens);
    return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([day, tokens]) => ({ day, tokens }));
}

function firstUsageAtOrAfter(points: Point[], day: string) {
    let start = 0, end = points.length;
    while (start < end) {
        const middle = Math.floor((start + end) / 2);
        if (points[middle].day < day) start = middle + 1;
        else end = middle;
    }
    return start;
}

export function nearestUsageIndex(points: Point[], selected: string) {
    const next = firstUsageAtOrAfter(points, selected);
    if (next === points.length) return Math.max(0, points.length - 1);
    if (next === 0 || points[next].day === selected) return next;
    return date(selected).getTime() - date(points[next - 1].day).getTime() <= date(points[next].day).getTime() - date(selected).getTime() ? next - 1 : next;
}

export function adjacentUsageDay(points: Point[], selected: string, key: string) {
    if (key === 'Home') return points[0]?.day;
    if (key === 'End') return points.at(-1)?.day;
    const next = firstUsageAtOrAfter(points, selected);
    if (key === 'ArrowRight') return points[points[next]?.day === selected ? next + 1 : next]?.day;
    if (key === 'ArrowLeft') return points[next - 1]?.day;
}

type TimelinePosition = { left: number; speed: number };
type TimelineMotion = { target: number; take: () => TimelinePosition; cancel: () => void };
const runningTimelines = new WeakMap<HTMLDivElement, TimelineMotion>();

export function animateTimelineScroll(node: HTMLDivElement, target: number, onComplete: () => void = () => {}) {
    const previous = runningTimelines.get(node);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (previous?.target === target && !reduced) return previous.cancel;

    // Retarget without scrolling back to the old visual position first. Keep
    // fractional pixels and the incoming velocity when clicks overlap.
    const { left: start, speed } = previous?.take() ?? { left: node.scrollLeft, speed: 0 };
    const distance = target - start;
    if (Math.abs(distance) < .5 || reduced) {
        node.classList.remove('is-animating');
        if (previous || start !== target) node.scrollTo({ left: target, behavior: 'instant' });
        onComplete();
        return () => {};
    }

    const duration = Math.min(480, 155 + Math.sqrt(Math.abs(distance)) * 5.5);
    const lead = previous ? Math.min(1, Math.max(0, speed * duration / (3 * distance))) : .54;
    // The Bezier's x controls are 1/3 and 2/3, so its parameter is elapsed
    // time. This gives both the compositor and the fallback the same curve.
    const position = (t: number): TimelinePosition => {
        const eased = 3 * lead * t * (1 - t) ** 2 + t * t * (3 - 2 * t);
        const slope = 3 * (1 - t) * (lead * (1 - 3 * t) + 2 * t);
        return { left: start + distance * eased, speed: distance * slope / duration };
    };
    const track = node.querySelector?.<HTMLElement>('.daily-timeline-track');
    let animation: Animation | undefined;
    let frame = 0;
    let progress = 0;
    let finished = false;
    const take = () => {
        let visible = position(progress);
        if (animation) {
            const time = animation.currentTime;
            if (typeof time === 'number' || time === null) {
                visible = position(Math.max(0, Math.min(1, (time ?? 0) / duration)));
            } else if (track) {
                // Non-time-based implementations may only expose a transform.
                const matrix = window.getComputedStyle(track).transform;
                const offset = matrix === 'none' ? 0 : new DOMMatrixReadOnly(matrix).m41;
                visible = { left: node.scrollLeft - offset, speed: 0 };
            }
            animation.onfinish = null;
            animation.cancel();
        } else {
            cancelAnimationFrame(frame);
        }
        finished = true;
        runningTimelines.delete(node);
        return visible;
    };
    const cancel = () => {
        if (finished) return;
        const visible = take();
        node.classList.remove('is-animating');
        if (animation) node.scrollTo({ left: visible.left, behavior: 'instant' });
    };
    const finish = () => {
        if (finished) return;
        finished = true;
        runningTimelines.delete(node);
        node.classList.remove('is-animating');
        onComplete();
    };
    runningTimelines.set(node, { target, take, cancel });
    node.classList.add('is-animating');
    if (track?.animate) {
        node.scrollTo({ left: target, behavior: 'instant' });
        animation = track.animate([
            { transform: `translate3d(${distance}px,0,0)` },
            { transform: 'translate3d(0,0,0)' },
        ], { duration, easing: `cubic-bezier(.333333,${lead},.666667,1)`, fill: 'backwards' });
        animation.onfinish = finish;
    } else {
        const started = performance.now();
        const tick = (now: number) => {
            if (finished) return;
            progress = Math.min(1, Math.max(0, (now - started) / duration));
            node.scrollTo({ left: position(progress).left, behavior: 'instant' });
            if (progress < 1) frame = requestAnimationFrame(tick);
            else finish();
        };
        frame = requestAnimationFrame(tick);
    }
    return cancel;
}

const TimelineDay = memo(function TimelineDay({ day, tokens, peak, active }: Point & { peak: number; active: boolean }) {
    const amount = formatTokens(tokens);
    const fullAmount = exact(tokens);
    const dateLabel = day.slice(5).replace('-', '/');
    return (
        <button
            type="button"
            tabIndex={-1}
            className="daily-timeline-day"
            data-trend-day={day}
            aria-pressed={active}
            aria-label={`${amount} ${dateLabel}，${day}，${fullAmount} Token，查看当天详情`}
            title={`${day} · ${fullAmount} Token`}
        >
            <span className="daily-timeline-bar-area">
                <span className="daily-timeline-value">{amount}</span>
                <span className="daily-timeline-bar" style={{
                    height: `calc((100% - 24px) * ${tokens / peak})`,
                    background: active
                        ? 'var(--journal-accent)'
                        : `color-mix(in srgb, var(--heat0), var(--journal-bar-high, var(--journal-bar)) ${24 + Math.sqrt(Math.min(1, Math.max(0, tokens) / Math.max(1, peak))) * 76}%)`,
                }} />
            </span>
            <span className="daily-timeline-date">{dateLabel}</span>
        </button>
    );
});

// Keep the same flat set of buttons in the DOM. During a click sequence
// React only visits the groups containing the old and new selection.
const timelineGroupSize = 32;
const TimelineGroup = memo(function TimelineGroup({ points, peak, selected }: {
    points: Point[];
    peak: number;
    selected?: string;
}) {
    return points.map(p => (
        <TimelineDay key={p.day} day={p.day} tokens={p.tokens} peak={peak} active={p.day === selected} />
    ));
});

export const DailyTokenChart = memo(function DailyTokenChart({ points, selected, onSelect, onPrefetchDay }: {
    points: Point[];
    selected: string;
    onSelect: (day: string) => void;
    onPrefetchDay?: (day: string) => void;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const current = useRef({ points, selected, onSelect });
    useIsomorphicLayoutEffect(() => { current.current = { points, selected, onSelect }; }, [points, selected, onSelect]);
    const dayKey = useMemo(() => points.map(p => p.day).join(','), [points]);
    const groups = useMemo(() => {
        const result: Point[][] = [];
        for (let i = 0; i < points.length; i += timelineGroupSize) {
            result.push(points.slice(i, i + timelineGroupSize));
        }
        return result;
    }, [points]);
    const hasPoints = points.length > 0;
    const userScrolling = useRef(false);
    const dragging = useRef(false);
    const suppressClick = useRef(false);
    const hoverDay = useDayHover(selected, onPrefetchDay);
    const selectedIndex = nearestUsageIndex(points, selected);
    const cancelAnimation = useRef(() => {});
    const positioned = useRef<{ dayKey: string; selected: string } | null>(null);

    const requested = useRef(selected);
    const pressedDay = useRef<string | undefined>(undefined);
    const center = useCallback((index: number) => {
        const node = scrollRef.current;
        if (!node) return;
        // Stop a wheel glide, but pass a running click animation straight
        // through so the new target inherits its position and speed.
        if (!runningTimelines.has(node)) cancelAnimation.current();
        userScrolling.current = false;
        node.classList.remove('is-scrolling');
        cancelAnimation.current = animateTimelineScroll(node, timelineOffset(node, index));
    }, []);

    const selectDay = useCallback((day: string) => {
        const { points, onSelect } = current.current;
        const changed = day !== requested.current;
        requested.current = day;
        center(nearestUsageIndex(points, day));
        if (changed) startTransition(() => onSelect(day));
    }, [center]);

    useIsomorphicLayoutEffect(() => {
        const node = scrollRef.current;
        if (!node) {
            positioned.current = null;
            return;
        }
        const previous = positioned.current;
        positioned.current = { dayKey, selected };
        requested.current = selected;
        if (previous?.dayKey === dayKey) {
            if (previous.selected !== selected) center(selectedIndex);
        } else {
            cancelAnimation.current();
            userScrolling.current = false;
            const target = timelineOffset(node, selectedIndex);
            if (Math.abs(node.scrollLeft - target) >= .5) node.scrollTo({ left: target, behavior: 'instant' });
        }
    }, [selected, dayKey, selectedIndex, center]);

    useIsomorphicLayoutEffect(() => {
        const node = scrollRef.current;
        if (!node) return;
        // Start observing in the same frame as positioning. Resizes between paint
        // and passive effects would otherwise leave the selected day offscreen.
        const align = () => {
            if (userScrolling.current || !node.clientWidth) return;
            cancelAnimation.current();
            const target = timelineOffset(node, nearestUsageIndex(current.current.points, requested.current));
            if (Math.abs(node.scrollLeft - target) >= .5) node.scrollTo({ left: target, behavior: 'instant' });
        };
        const observer = new ResizeObserver(align);
        observer.observe(node);
        // A shrink and a restore within a frame can clamp scrollLeft without
        // a net size change. ResizeObserver alone won't see that case.
        window.addEventListener('resize', align);
        return () => {
            window.removeEventListener('resize', align);
            observer.disconnect();
        };
    }, [dayKey]);

    useEffect(() => {
        const node = scrollRef.current;
        if (!node) return;
        let timer: ReturnType<typeof setTimeout>;
        let startX = 0, startScroll = 0, pointer: number | null = null;
        let touchPointer: number | null = null;
        let gestureStart = node.scrollLeft;
        const beginScroll = () => {
            if (!userScrolling.current) gestureStart = node.scrollLeft;
            userScrolling.current = true;
            node.classList.add('is-scrolling');
        };
        const settle = () => {
            if (!userScrolling.current || dragging.current || frame) return;
            // A page pan, edge bounce, or subpixel wheel event may not have
            // moved the chart at all. Preserve a selected day with no bar.
            if (Math.abs(node.scrollLeft - gestureStart) < .5) {
                // A cancelled touch or a wheel at the edge may have interrupted
                // an animation without panning. Never leave a half-centred bar.
                center(nearestUsageIndex(current.current.points, requested.current));
                return;
            }
            const { points: currentPoints } = current.current;
            const middle = Math.round((node.scrollLeft + node.clientWidth / 2) / timelineStep(node) - .5);
            const index = node.scrollLeft < 1 ? 0 : node.scrollLeft >= node.scrollWidth - node.clientWidth - 1
                ? currentPoints.length - 1 : Math.min(currentPoints.length - 1, Math.max(0, middle));
            const point = currentPoints[index];
            if (!point) return;
            node.classList.remove('is-dragging');
            selectDay(point.day);
        };
        const scroll = () => {
            if (!userScrolling.current || dragging.current) return;
            clearTimeout(timer);
            timer = setTimeout(settle, 100);
        };
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        let frame = 0, destination = 0, direction = 0;
        const stopWheel = () => {
            cancelAnimationFrame(frame);
            frame = 0;
        };
        const glide = (delta: number) => {
            const start = node.scrollLeft;
            // Accumulate detents, but reverse immediately from the visible position.
            const base = frame && direction === Math.sign(delta) ? destination : start;
            direction = Math.sign(delta);
            const timelineColumnWidth = timelineStep(node);
            const steps = Math.max(1, Math.round(Math.abs(delta) / timelineColumnWidth));
            const column = Math.round(base / timelineColumnWidth) + direction * steps;
            destination = Math.max(0, Math.min(node.scrollWidth - node.clientWidth, column * timelineColumnWidth));
            stopWheel();
            const started = performance.now();
            const tick = (now: number) => {
                const t = Math.max(0, Math.min(1, (now - started) / 170));
                node.scrollLeft = start + (destination - start) * (1 - (1 - t) ** 2);
                if (t < 1) frame = requestAnimationFrame(tick);
                else {
                    frame = 0;
                    scroll();
                }
            };
            cancelAnimation.current = stopWheel;
            frame = requestAnimationFrame(tick);
        };
        const wheel = (event: WheelEvent) => {
            if (event.ctrlKey) return;
            const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
            const mode = event.deltaMode;
            const delta = event.deltaY * (mode === 1 ? 16 : mode === 2 ? node.clientWidth : 1);
            const travel = vertical ? delta : event.deltaX;
            if (!travel) return;
            // The underlying scroll offset already equals the click target.
            // Interrupt first so a reversal uses the position on screen.
            const interrupted = runningTimelines.has(node);
            if (interrupted) cancelAnimation.current();
            const limit = node.scrollWidth - node.clientWidth;
            if (limit <= 0 || (travel < 0 ? node.scrollLeft <= 0 : node.scrollLeft >= limit - .5)) {
                if (interrupted) center(nearestUsageIndex(current.current.points, requested.current));
                return;
            }
            // WheelEvent has no device type. Keep fine pixel input and horizontal pans direct.
            const discrete = vertical && !event.deltaX && (mode !== 0 || Math.abs(delta) >= 48 && Number.isInteger(delta));
            const smooth = discrete && !reducedMotion.matches;
            if (!frame || !smooth) cancelAnimation.current();
            beginScroll();
            if (vertical) {
                event.preventDefault();
                if (smooth) glide(delta);
                else node.scrollLeft += delta;
            }
            scroll();
        };
        const down = (event: PointerEvent) => {
            if (!event.isPrimary || event.button !== 0) return;
            suppressClick.current = false;
            pressedDay.current = (event.target as Element).closest<HTMLElement>('[data-trend-day]')?.dataset.trendDay;
            clearTimeout(timer);
            // A press is not a drag. Keep the bar under the initial press
            // as the click target even when the track moves before release.
            stopWheel();
            userScrolling.current = false;
            node.classList.remove('is-scrolling');
            if (event.pointerType !== 'mouse') {
                touchPointer = event.pointerId;
                startScroll = node.scrollLeft;
                return;
            }
            if (pressedDay.current) {
                event.preventDefault();
                node.focus({ preventScroll: true });
            }
            pointer = event.pointerId;
            startX = event.clientX;
        };
        const move = (event: PointerEvent) => {
            if (pointer !== event.pointerId) return;
            if (!dragging.current) {
                if (Math.abs(event.clientX - startX) < 5) return;
                cancelAnimation.current();
                startScroll = node.scrollLeft;
                beginScroll();
                dragging.current = true;
                pressedDay.current = undefined;
            }
            suppressClick.current = true;
            node.classList.add('is-dragging');
            if (!node.hasPointerCapture(event.pointerId)) node.setPointerCapture(event.pointerId);
            event.preventDefault();
            node.scrollLeft = startScroll - (event.clientX - startX);
        };
        const up = (event: PointerEvent) => {
            if (touchPointer === event.pointerId) {
                touchPointer = null;
                // A native pan takes ownership via pointercancel. Taps leave
                // the compositor animation intact, as mouse clicks do.
                if (event.type === 'pointercancel') {
                    pressedDay.current = undefined;
                    const moving = runningTimelines.has(node);
                    cancelAnimation.current();
                    beginScroll();
                    if (!moving) gestureStart = startScroll;
                    scroll();
                }
                return;
            }
            if (pointer !== event.pointerId) return;
            pointer = null;
            if (event.type === 'pointercancel') pressedDay.current = undefined;
            if (!dragging.current) return;
            dragging.current = false;
            node.classList.remove('is-dragging');
            if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
            setTimeout(() => { suppressClick.current = false; }, 0);
            scroll();
        };
        node.addEventListener('scroll', scroll, { passive: true });
        node.addEventListener('wheel', wheel, { passive: false });
        node.addEventListener('pointerdown', down);
        node.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        return () => {
            clearTimeout(timer);
            cancelAnimation.current();
            userScrolling.current = false;
            pressedDay.current = undefined;
            dragging.current = false;
            node.classList.remove('is-dragging', 'is-scrolling');
            node.removeEventListener('scroll', scroll);
            node.removeEventListener('wheel', wheel);
            node.removeEventListener('pointerdown', down);
            node.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
        };
    }, [hasPoints, selectDay, center]);

    const peak = useMemo(() => {
        let peakVal = 1;
        for (const p of points) if (p.tokens > peakVal) peakVal = p.tokens;
        return peakVal;
    }, [points]);

    return (
        <div className="daily-timeline">
            {points.length ? (
                <>
                    <div
                        ref={scrollRef}
                        className="daily-chart-scroll daily-timeline-scroll"
                        data-selected-index={selectedIndex}
                        onPointerDown={event => { delete event.currentTarget.dataset.keyboard; }}
                        onBlur={event => { delete event.currentTarget.dataset.keyboard; }}
                        onClick={event => {
                            if (suppressClick.current) return;
                            const hit = (event.target as Element).closest<HTMLElement>('[data-trend-day]')?.dataset.trendDay;
                            const day = event.detail > 0 ? pressedDay.current ?? hit : hit;
                            pressedDay.current = undefined;
                            if (day) {
                                hoverDay();
                                selectDay(day);
                            }
                        }}
                        role="region"
                        aria-label="每日用量，左右滑动或使用方向键选择日期"
                        tabIndex={0}
                        onKeyDown={event => {
                            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                            event.currentTarget.dataset.keyboard = 'true';
                            event.preventDefault();
                            const next = adjacentUsageDay(points, requested.current, event.key);
                            if (next) selectDay(next);
                        }}
                    >
                        <div
                            className="daily-timeline-track"
                            onPointerOver={event => {
                                if (!onPrefetchDay || userScrolling.current || (scrollRef.current && runningTimelines.has(scrollRef.current))) return;
                                const day = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-trend-day]')?.dataset.trendDay;
                                hoverDay(event.pointerType !== 'touch' ? day : undefined);
                            }}
                            onPointerLeave={() => hoverDay()}
                        >
                            {groups.map((group, index) => (
                                <TimelineGroup key={index} points={group} peak={peak}
                                    selected={index === Math.floor(selectedIndex / timelineGroupSize) ? selected : undefined} />
                            ))}
                        </div>
                    </div>
                    <script dangerouslySetInnerHTML={{ __html: initialTimelineScroll }} />
                </>
            ) : <p className="empty-state">暂无有用量的日期</p>}
        </div>
    );
});

export type UsageDay = { day: string; tokens: number; input: number | null; output: number | null; cached: number | null; reasoning: number | null };
export type UsagePreset = 'all' | '7d' | '30d' | 'month' | 'custom';
export function usageRange(preset: UsagePreset, today: string) {
    return preset === '7d' ? { from: add(today, -6), to: today } : preset === '30d' ? { from: add(today, -29), to: today } : preset === 'month' ? { from: today.slice(0, 7) + '-01', to: today } : { from: '', to: '' };
}
// Sliding presets are relative to the business day. Keep absolute custom dates
// and reuse the object when nothing changed so cache keys and effects stay stable.
export function resolveUsageRange<T extends { preset?: string; from: string; to: string; offset?: number }>(saved: T, today: string): T {
    const { preset } = saved;
    if (preset !== '7d' && preset !== '30d' && preset !== 'month' && preset !== 'all') return saved;
    const range = usageRange(preset, today);
    if (saved.from === range.from && saved.to === range.to) return saved;
    return { ...saved, ...range, ...('offset' in saved ? { offset: 0 } : {}) };
}

export function summarizeUsage(days: UsageDay[]) {
    const records = days.slice().sort((a, b) => a.day.localeCompare(b.day));
    const sumField = (field: 'input' | 'output' | 'cached' | 'reasoning') => records.some(d => d[field] === null) ? null : records.reduce((s, d) => s + (d[field] ?? 0), 0);
    const tokens = records.reduce((s, d) => s + d.tokens, 0);
    const active = records.filter(d => d.tokens > 0);
    const input = sumField('input'), output = sumField('output'), cached = sumField('cached'), reasoning = sumField('reasoning');
    const peak = active.reduce<UsageDay | null>((a, d) => !a || d.tokens > a.tokens ? d : a, null);
    return { records, tokens, input, output, cached, reasoning, activeDays: active.length, average: active.length ? tokens / active.length : 0, peak, cacheRate: cached !== null && input !== null && input > 0 ? Math.min(100, cached / input * 100) : null };
}
export function usageTrend(days: UsageDay[], byDay = false) {
    const records = days.slice().sort((a, b) => a.day.localeCompare(b.day));
    const span = records.length ? (date(records.at(-1)!.day).getTime() - date(records[0].day).getTime()) / 86400000 : 0;
    const grain = byDay && span <= 730 ? 'day' : span > 730 ? 'month' : span > 120 ? 'week' : 'day';
    const buckets = new Map<string, number>();
    // Fill silent days as zero so a gap in activity never disappears from the chart.
    if (records.length) {
        const firstDay = records[0].day, lastDay = records.at(-1)!.day;
        let cursor = grain === 'month' ? firstDay.slice(0, 7) + '-01' : grain === 'week' ? monday(firstDay) : firstDay;
        while (cursor <= lastDay) {
            buckets.set(grain === 'month' ? cursor.slice(0, 7) : cursor, 0);
            if (grain === 'month') {
                const next = date(cursor);
                next.setUTCMonth(next.getUTCMonth() + 1);
                cursor = key(next);
            } else cursor = add(cursor, grain === 'week' ? 7 : 1);
        }
    }
    for (const d of records) {
        const bucket = grain === 'month' ? d.day.slice(0, 7) : grain === 'week' ? monday(d.day) : d.day;
        buckets.set(bucket, (buckets.get(bucket) ?? 0) + d.tokens);
    }
    let cumulative = 0;
    return { grain, points: [...buckets].map(([day, tokens]) => ({ day, tokens, cumulative: cumulative += tokens })) };
}

const usagePresetItems = [['7d', '近7天'], ['30d', '近30天'], ['month', labelText('本月')], ['all', '全部时间']] as const;

// A day is a child of the current report. Never overwrite the range in the tab
// cache. Browser Back returns to the report, even after stepping through days.
const dayChange = 'journal-usage-day';
function subscribeUsageDay(notify: () => void) {
    window.addEventListener('popstate', notify);
    window.addEventListener(dayChange, notify);
    return () => {
        window.removeEventListener('popstate', notify);
        window.removeEventListener(dayChange, notify);
    };
}
export function useUsageDay(today: string, initialDay = '') {
    const read = useCallback(() => {
        const query = new URLSearchParams(window.location.search);
        return journalLocation(query,today,['journal','usage']).detailDay ?? '';
    }, [today]);
    return useSyncExternalStore(subscribeUsageDay, read, () => initialDay);
}

export function openUsageDay(day: string) {
    if (!day) return;
    const url = new URL(window.location.href);
    const isChild = url.searchParams.get('detail') === '1';
    const state = isChild ? window.history.state : {
        ...window.history.state, usageParent: url.searchParams.get('page') === 'usage' ? 'trend' : 'home',
    };
    url.searchParams.set('page', 'usage');
    url.searchParams.set('date', day);
    url.searchParams.set('view', 'day');
    url.searchParams.set('detail', '1');
    try {
        if (isChild) window.history.replaceState(state, '', url);
        else window.history.pushState(state, '', url);
    } catch { /* Restricted webviews should not throw on history updates. */ }
    window.dispatchEvent(new Event(dayChange));
}

function leaveUsageDay() {
    if (window.history.state?.usageParent) return window.history.back();
    const url = new URL(window.location.href);
    url.searchParams.delete('detail');
    url.searchParams.set('view', 'month');
    try {
        window.history.replaceState(window.history.state, '', url);
    } catch { /* Restricted webviews should not throw on history updates. */ }
    window.dispatchEvent(new Event(dayChange));
}

export const UsageHeading = memo(function UsageHeading({ actions }: {
    currency?: string; onCurrency?: (currency: string) => void; actions?: ReactNode;
}) {
    return <JournalPageHeading title={labelText('用量与费用')} actions={actions}/>;
});

export const UsageRangeControls = memo(function UsageRangeControls({ preset, from, to, today, onChange, children, detailDay = '' }: { detailDay?: string; preset: UsagePreset; from: string; to: string; today: string; onChange: (value: { preset: UsagePreset; from: string; to: string }) => void; children?: ReactNode }) {
    const [expanded, setExpanded] = useState(false);
    const presetTrackRef = useSlidingIndicator(detailDay ? '' : preset);
    const fromOverview = useSyncExternalStore(subscribeUsageDay, () => window.history.state?.usageParent==='home', () => false);
    return (
        <div className="usage-control-bar" data-expanded={expanded}>
            {detailDay ? <div className="day-navigation">
                <JournalButton className="button back-to-trend" onClick={leaveUsageDay}><ChevronLeft size={15}/>{fromOverview ? '返回总览' : '返回趋势'}</JournalButton>
                <h2 aria-live="polite">{labelText('当日明细')}<span className="sr-only">{detailDay}</span></h2>
                <ReadingDatePicker value={detailDay} today={today} onChange={openUsageDay} label="明细日期"/>
            </div> : <>
            <div ref={presetTrackRef} className="usage-presets sliding-track" role="group" aria-label="用量日期范围">
                {usagePresetItems.map(([id, label]) => (
                    <button type="button" key={id} aria-pressed={preset === id} onClick={() => onChange({ preset: id, ...usageRange(id, today) })}>{label}</button>
                ))}
            </div>
            <div className="usage-date-range">
                <JournalDatePicker label={labelText('开始日期')} value={from} today={today} max={to || today} allowClear onChange={day => onChange({ preset: 'custom', from: day, to })} />
                <span>—</span>
                <JournalDatePicker label={labelText('结束日期')} value={to} today={today} min={from || undefined} allowClear onChange={day => onChange({ preset: 'custom', from, to: day })} />
            </div>
            </>}
            {(!detailDay || children) && <button type="button" className="filter-toggle" aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>
                {expanded ? '收起' : detailDay ? '筛选' : preset==='custom' ? [from,to].filter(Boolean).join(' — ') || labelText('自定义日期') : children ? '日期与筛选' : labelText('自定义日期')}<ChevronDown size={14}/>
            </button>}
            {children && <div className="usage-private-filters">{children}</div>}
        </div>
    );
});

export const OverviewMetric = memo(function OverviewMetric({ label, value, unit, detail, date, meta, metaLabel, chipLabel, chip, icon, title }: {
    label: string; value: string; unit: string; detail?: string; date?: string; meta?: string; metaLabel?: string; chipLabel?: string; chip?: string; icon: ReactNode; title?: string;
}) {
    return (
        <Card className="usage-kpi">
            <div className="usage-kpi-label">
                <span>{label}</span>
                {meta && (
                    <span className="usage-kpi-chip" title={metaLabel ? `${metaLabel} ${meta}` : meta}>
                        <em>日均</em><b>{meta}</b>
                    </span>
                )}
                {chip && (
                    <span className="usage-kpi-chip">
                        {chipLabel && <em>{chipLabel}</em>}<b>{chip}</b>
                    </span>
                )}
                {date && <time className="peak-date usage-kpi-chip" dateTime={date}>{date}</time>}
                {!meta && !date && !chip && icon}
            </div>
            <div className="usage-kpi-number"><strong title={title}>{value}</strong>{unit && <small>{unit}</small>}</div>
            {detail && <p>{detail}</p>}
        </Card>
    );
});

const exactValue = (n: number | null) => n === null ? '—' : exact(Math.round(n));
const compactValue = (n: number | null) => n === null ? '—' : formatTokens(Math.round(n));

type UsageModel = { name: string; total: number };

export function modelShares(models: UsageModel[], tokens: number) {
    if (!Number.isSafeInteger(tokens) || tokens <= 0) return [];
    const counts = new Map<string, number>();
    let remaining = tokens;
    for (const { name, total } of models) {
        if (!name || !Number.isSafeInteger(total) || total <= 0) continue;
        if (total > remaining) return [];
        counts.set(name, (counts.get(name) ?? 0) + total);
        remaining -= total;
    }
    if (remaining) counts.set('未分模型', (counts.get('未分模型') ?? 0) + remaining);
    return Array.from(counts, ([name, total]) => ({ name, total, percent: 100 * total / tokens }))
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

const ModelShares = memo(function ModelShares({ models, tokens, loading, charges }: {
    models: UsageModel[]; tokens: number; loading: boolean; charges?: ModelFee[]; currency?: string;
}) {
    const fees = useMemo(() => new Map(charges?.map(row=>[row.name,row])), [charges]);
    const showFees = fees.size > 0;
    const amount = (name:string, total:number) => {
        const row=fees.get(name);
        if (!row || row.tokens !== total) return '—';
        const pico=modelAmount(row);
        if (row.unpricedTokens === total || !pico) return '—';
        return <>{moneyUnit}{feeMoney(pico)}</>;
    };
    const rows = useMemo(() => modelShares(models, tokens), [models, tokens]);
    if (!rows.length) return <p className="usage-table-empty">{loading ? '—' : '所选范围暂无模型用量'}</p>;
    return <div className="usage-table-scroll" tabIndex={0} role="region" aria-label={labelText('模型用量占比')}>
        <table className="usage-daily-table model-shares" data-fees={showFees || undefined}>
            <caption className="sr-only">各模型用量占所选范围总 Token 的比例</caption>
            <thead><tr><th scope="col">{labelText('模型')}</th><th scope="col">{labelText('Token 用量')}</th><th scope="col">占总用量</th>{showFees && <th scope="col">{labelText('预估费用')}</th>}</tr></thead>
            <tbody>{rows.map(({name, total, percent}) => (
                <tr key={name}>
                    <th scope="row" title={name}>{name}</th>
                    <td>{exact(total)}</td>
                    <td><div className="share-value">
                        <span aria-hidden="true"><i style={{width: percent + '%'}} /></span>
                        <strong>{percent < 0.01 ? '<0.01%' : percent.toFixed(2) + '%'}</strong>
                    </div></td>
                    {showFees && <td className="daily-cost">{amount(name,total)}</td>}
                </tr>
            ))}</tbody>
        </table>
    </div>;
});

function combinedSeries(trend:ReturnType<typeof usageTrend>, fee:FeeTotal|undefined, cny:boolean, cumulative:boolean) {
    const symbol = moneyUnit;
    const buckets = new Map<string,{amount:bigint; priced:number; total:number}>();
    for (const row of fee?.daily ?? []) {
        const key = trend.grain === 'month' ? row.day.slice(0,7) : trend.grain === 'week' ? monday(row.day) : row.day;
        const item = buckets.get(key) ?? {amount:BIG_0,priced:0,total:0};
        item.amount += BigInt(amountOf(row));
        item.priced += cny ? row.cnyTokens : row.pricedTokens;
        item.total += row.pricedTokens + row.unpricedTokens;
        buckets.set(key,item);
    }
    let running = BIG_0, counted = 0;
    const amount = (value:bigint, priced:number, tokens:number) => {
        if (!fee?.daily) return '—';
        if (!priced && tokens) return '—';
        return symbol + feeMoney(String(value));
    };
    return trend.points.map(p=>{
        const row = buckets.get(p.day);
        const matched = (row?.total ?? 0) === p.tokens;
        const price = matched ? row?.amount ?? BIG_0 : BIG_0;
        const priced = matched ? row?.priced ?? 0 : 0;
        running += price;
        counted += priced;
        const lines = cumulative
            ? ['累计用量  '+exact(p.cumulative)+' Token','累计费用  '+amount(running,counted,p.cumulative)]
            : [(trend.grain==='day'?'当日':'当期')+'用量  '+exact(p.tokens)+' Token','预估费用  '+(matched ? amount(price,priced,p.tokens) : '—')];
        const value = cumulative ? p.cumulative : p.tokens;
        const cost = fee?.daily && (!value || (cumulative ? counted : priced)) ? Number(cumulative ? running : price)/1e12 : null;
        return { day:p.day, value, cost, lines, label:lines.join('，') };
    });
}

export const UsageDashboard = memo(function UsageDashboard({ days, onDay, detailDay = '', models, loading = false, error = '', fee, feePending = false, onRetryFee, details = [] }: {
    models?: UsageModel[];
    days: UsageDay[];
    loading?: boolean;
    error?: string;
    onDay?:(day:string)=>void;
    detailDay?:string;
    currency?:string;
    fee?: FeeTotal;
    feePending?: boolean;
    onRetryFee?: () => void;
    details?: { id: string; label: string; content: ReactNode }[];
}) {
    const [mode, setMode] = useState('daily');
    const [rangeTab, setRangeTab] = useState('daily');
    const [dayTab, setDayTab] = useState('shares');
    const tab = detailDay ? dayTab : rangeTab;
    const setTab = detailDay ? setDayTab : setRangeTab;
    const summary = useMemo(() => summarizeUsage(days), [days]);
    const detailPanel = useRef<HTMLDivElement>(null);
    const wasDetail = useRef(Boolean(detailDay));
    useIsomorphicLayoutEffect(() => {
        const isDetail = Boolean(detailDay);
        if (wasDetail.current === isDetail) return;
        wasDetail.current = isDetail;
        const workspace = detailPanel.current?.closest('.usage-workspace');
        const target = workspace?.querySelector<HTMLElement>(isDetail ? '.back-to-trend' : '.usage-presets button[aria-pressed=true],.usage-date-range button');
        target?.focus({preventScroll:true});
        workspace?.scrollIntoView({block:'start'});
    }, [detailDay]);
    const cny = useCny;
    const symbol = moneyUnit;
    const trend = useMemo(() => usageTrend(summary.records,true), [summary.records]);
    const hasRecords = summary.records.length > 0;
    const series = useMemo(()=>combinedSeries(trend,fee,cny,mode==='cumulative'),[trend,fee,cny,mode]);
    const dailyFees = useMemo(()=>new Map(fee?.daily?.map(row=>[row.day,row])),[fee]);
    const priced = fee && (cny ? fee.cnyTokens : fee.pricedTokens);
    const total = fee && (priced || !summary.tokens) ? BigInt(amountOf(fee)) : null;
    const average = total !== null && summary.activeDays ? total / BigInt(summary.activeDays) : null;
    const dailyRows = useMemo(
        () => summary.records.slice().reverse().map(d => {
            const row=dailyFees.get(d.day);
            const known=row && (cny ? row.cnyTokens : row.pricedTokens);
            const cost=row && row.pricedTokens+row.unpricedTokens===d.tokens
                ? known || !d.tokens ? symbol+feeMoney(amountOf(row)) : '—'
                : '—';
            return (
            <tr key={d.day}>
                <th scope="row">{onDay ? <button type="button" className="open-report-day" aria-label={d.day+' 查看当日明细'} onClick={()=>onDay(d.day)}>{d.day}<ChevronRight size={14}/></button> : d.day}</th>
                <td>{exactValue(d.tokens)}</td>
                <td>{exactValue(d.input)}</td>
                <td>{exactValue(d.output)}</td>
                <td>{d.cached === null || d.input === null || d.input === 0 ? '—' : Math.min(100, d.cached / d.input * 100).toFixed(1) + '%'}</td>
                <td className="daily-cost">{cost}</td>
            </tr>
        );}),
        [summary.records,dailyFees,cny,symbol,onDay],
    );

    const unavailable = '—';
    const avgTokensMeta = hasRecords ? compactValue(summary.average) : undefined;
    const avgCostMeta = hasRecords && average !== null ? symbol + feeMoney(String(average)) : undefined;
    const modeTrackRef = useSlidingIndicator(detailDay ? '' : mode);
    const detailTabItems = useMemo(
        () => [...(detailDay ? [] : [{ id: 'daily', label: labelText('每日记录') }]), ...(models ? [{ id: 'shares', label: labelText('模型用量占比') }] : []), ...details],
        [detailDay, models, details],
    );
    const view = detailDay ? 'day' : 'range';
    const detailTrackRef = useSlidingIndicator(view + ':' + tab + ':' + detailTabItems.length);
    const stats = useMemo<{ label: string; value: string; unit: string; Icon: typeof Zap; date?: string; meta?: string; metaLabel?: string }[]>(() => [
        {
            label: labelText('Token 总用量'),
            value: detailDay ? exactValue(summary.tokens) : compactValue(summary.tokens),
            unit: 'Token',
            Icon: Zap,
            meta: detailDay ? undefined : avgTokensMeta,
            metaLabel: '活跃日均用量',
        },
        {
            label: onRetryFee ? (fee ? '上次预估费用' : '费用加载失败') : labelText('预估费用'),
            value: total === null ? unavailable : symbol + feeMoney(String(total)),
            unit: '',
            Icon: Database,
            meta: detailDay ? undefined : avgCostMeta,
            metaLabel: labelText('活跃日均费用'),
        },
        ...(detailDay ? [
            { label: labelText('输入'), value: exactValue(summary.input), unit: 'Token', Icon: ArrowDownLeft },
            { label: labelText('输出'), value: exactValue(summary.output), unit: 'Token', Icon: ArrowUpRight },
            { label: '其中缓存输入', value: exactValue(summary.cached), unit: 'Token', Icon: Database },
            { label: labelText('缓存命中率'), value: summary.cacheRate === null ? '—' : summary.cacheRate.toFixed(1) + '%', unit: '', Icon: Activity },
        ] : [
            { label: labelText('活跃天数'), value: String(summary.activeDays), unit: labelText('天'), Icon: CalendarDays },
            { label: '单日峰值', value: summary.peak ? compactValue(summary.peak.tokens) : '—', unit: 'Token', date: summary.peak?.day, Icon: ArrowUpRight },
        ]),
    ], [detailDay, summary.tokens, summary.input, summary.output, summary.cached, summary.cacheRate, summary.activeDays, summary.peak, avgTokensMeta, avgCostMeta, onRetryFee, fee, total, symbol]);

    const breakdownParts = useMemo(() => {
        if (detailDay || !hasRecords || summary.tokens <= 0 || summary.input === null || summary.output === null) return null;
        const cached = summary.cached ?? 0;
        const freshInput = Math.max(0, summary.input - cached);
        const reasoning = summary.reasoning ?? 0;
        const standardOutput = Math.max(0, summary.output - reasoning);
        const parts: { key: string; label: string; tokens: number; pct: number }[] = [
            ...(summary.cached !== null && cached > 0 ? [{ key: 'cached', label: labelText('缓存命中'), tokens: cached, pct: (cached / summary.tokens) * 100 }] : []),
            ...(freshInput > 0 ? [{ key: 'input', label: summary.cached !== null ? labelText('常规输入') : labelText('输入'), tokens: freshInput, pct: (freshInput / summary.tokens) * 100 }] : []),
            ...(standardOutput > 0 ? [{ key: 'output', label: labelText('输出'), tokens: standardOutput, pct: (standardOutput / summary.tokens) * 100 }] : []),
            ...(summary.reasoning !== null && reasoning > 0 ? [{ key: 'reasoning', label: labelText('推理'), tokens: reasoning, pct: (reasoning / summary.tokens) * 100 }] : []),
        ];
        return parts.length ? parts : null;
    }, [detailDay, hasRecords, summary.tokens, summary.input, summary.output, summary.cached, summary.reasoning]);

    return (
        <div ref={detailPanel} className="usage-dashboard" data-day={detailDay || undefined} aria-busy={loading}>
            {error && <div role="alert" className="error-banner">{error}</div>}
            <div className="usage-kpis" aria-busy={feePending}>
                {stats.map(({ label, value, unit, date, meta, metaLabel, Icon }) => (
                    <OverviewMetric key={label} label={label}
                        icon={<Icon size={16} />} title={label === labelText('Token 总用量') ? exactValue(summary.tokens) : undefined} value={hasRecords ? value : '—'} unit={unit} date={date} meta={meta} metaLabel={metaLabel} />
                ))}
                {breakdownParts && (
                    <div className="token-breakdown-strip" role="region" aria-label="Token 构成分布">
                        <div className="token-breakdown-head">
                            <div className="token-breakdown-legend">
                                {breakdownParts.map(p => (
                                    <span key={p.key} className="token-breakdown-item" title={`${p.label} ${exact(p.tokens)} Token (${p.pct.toFixed(1)}%)`}>
                                        <i className={`tb-dot tb-${p.key}`} aria-hidden="true" />
                                        <span>{p.label}</span>
                                        <b className="mono">{compactValue(p.tokens)}</b>
                                        <em>{p.pct.toFixed(1)}%</em>
                                    </span>
                                ))}
                            </div>
                            {summary.cacheRate !== null && (
                                <span className="token-cache-pill" title="缓存输入占总输入比例">
                                    <em>{labelText('缓存命中率')}</em>
                                    <b className="mono">{summary.cacheRate.toFixed(1)}%</b>
                                </span>
                            )}
                        </div>
                        <div className="token-breakdown-bar" aria-hidden="true">
                            {breakdownParts.map(p => (
                                <span key={p.key} className={`tb-seg tb-${p.key}`} style={{ width: `${Math.max(0.8, p.pct).toFixed(2)}%` }} />
                            ))}
                        </div>
                    </div>
                )}
            </div>
            {onRetryFee && <JournalButton className="button usage-retry" onClick={onRetryFee}>重试费用</JournalButton>}
            {!detailDay && <div className="usage-analysis-row combined-analysis">
                <Card className="usage-trend-panel">
                    <div className="usage-panel-heading">
                        <div><h2>用量与费用趋势</h2>
                        <p className="combined-legend"><span>▮ Token</span> <span>━ 预估费用</span></p></div>
                        <div className="combined-controls">
                        <div ref={modeTrackRef} className="usage-presets sliding-track" role="group" aria-label="趋势显示方式">
                            <button type="button" aria-pressed={mode==='daily'} onClick={()=>setMode('daily')}>{trend.grain==='month'?'每月':'每日'}</button>
                            <button type="button" aria-pressed={mode==='cumulative'} onClick={()=>setMode('cumulative')}>累计</button>
                        </div></div>
                    </div>
                    {hasRecords ? <div className="usage-trend-chart">
                        <ReportPlot key={summary.records[0].day+summary.records.at(-1)!.day} points={series} onDay={trend.grain==='day' ? onDay : undefined} symbol={symbol} name={mode==='daily'?'分期用量与费用':'累计用量与累计费用'}/>
                    </div> : loading ? <div className="usage-trend-chart"><ChartLoading/></div> : <div className="usage-empty"><Activity size={26}/><p>所选范围暂无用量</p></div>}
                </Card>
            </div>}
            <Card className="usage-detail-panel">
                <div className="usage-detail-heading">
                    {detailTabItems.length === 1 ? <h2 className="usage-detail-title">{detailTabItems[0].label}</h2> :
                    <div key={view} ref={detailTrackRef} className="usage-detail-tabs sliding-track" role="group" aria-label="用量明细内容">
                        {detailTabItems.map(item => (
                            <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>
                        ))}
                    </div>}
                    <span>{detailDay || (hasRecords ? `${summary.records.length} 个记录日` : loading ? '—' : labelText('暂无记录'))}</span>
                </div>
                <div className="usage-detail-body panel-reveal" key={tab + ':' + detailDay}>
                    {detailDay && !hasRecords ? <p className="usage-table-empty">{loading ? '正在加载当日明细…' : error ? '当日明细加载失败' : labelText('当天暂无用量记录')}</p> : tab === 'daily' ? (
                        <div className="usage-table-scroll" tabIndex={0} role="region" aria-label="每日用量记录">
                            <table className="usage-daily-table daily-records">
                                <thead><tr><th>{labelText('日期')}</th><th>总用量</th><th>{labelText('输入')}</th><th>{labelText('输出')}</th><th>{labelText('缓存命中率')}</th><th>{labelText('预估费用')}</th></tr></thead>
                                <tbody>{dailyRows}</tbody>
                            </table>
                            {!hasRecords && <p className="usage-table-empty">{loading ? '—' : '所选范围内暂无记录'}</p>}
                        </div>
                    ) : tab === 'shares' && models ? (
                        <ModelShares charges={detailDay ? fee?.modelFees : undefined} models={models} tokens={summary.tokens} loading={loading} />
                    ) : details.find(d => d.id === tab)?.content}
                </div>
            </Card>
        </div>
    );
});
