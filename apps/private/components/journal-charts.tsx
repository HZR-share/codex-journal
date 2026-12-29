'use client';
import {language} from '../lib/locale';
import {unit as moneyUnit} from '../lib/presentation';
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

export const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const zhNumber = new Intl.NumberFormat(language);
export const exact = (n: number | bigint) => zhNumber.format(n);
export function formatTokens(n: number) {
    if (n >= 100000000) return (n / 100000000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '亿';
    if (n >= 10000) return (n / 10000).toFixed(n >= 1000000 ? 0 : 1).replace(/\.0$/, '') + '万';
    return exact(n);
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const safeNonNeg = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

function formatAxisMoney(value: number, symbol: string) {
    if (!Number.isFinite(value) || value === 0) return symbol + '0';
    if (value >= 10000) return symbol + (value / 10000).toFixed(value >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万';
    if (value >= 100) return symbol + zhNumber.format(Math.round(value));
    return symbol + Number(value.toPrecision(3));
}

export type ReportPoint = { day: string; value: number | null; label: string; cost?: number | null; lines?: string[] };
export const ReportPlot = memo(function ReportPlot({ points, name, line = false, currency = false, hourly = false, onDay, symbol, className = '' }: {
    points: ReportPoint[]; name: string; line?: boolean; currency?: boolean; hourly?: boolean; symbol?: string; onDay?:(day:string)=>void; className?: string;
}) {
    const gradientId = useId().replace(/:/g, '');
    const host = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    const [keyboard, setKeyboard] = useState<number | null>(null);
    const [pointer, setPointer] = useState<number | null>(null);
    const active = pointer ?? keyboard;
    useIsomorphicLayoutEffect(() => {
        const node = host.current;
        if (!node) return;
        const measure = ({ width, height }: Pick<DOMRect, 'width' | 'height'>) => {
            width = Math.round(width);
            height = Math.round(height);
            if (width > 0 && height > 0) {
                setSize(prev => prev?.width === width && prev.height === height ? prev : { width, height });
            }
        };
        measure(node.getBoundingClientRect());
        const observer = new ResizeObserver(([entry]) => measure(entry.contentRect));
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    const geometry = useMemo(() => {
        if (!size || !points.length) return null;
        const peak = points.reduce((maxVal, p) => Math.max(maxVal, safeNonNeg(p.value)), currency ? 0.01 : 1);
        const unit = 10 ** Math.floor(Math.log10(Math.max(1e-12, peak / 4)));
        const step = Math.max(currency ? 1e-12 : 1, ([1, 2, 5, 10].find(n => n * unit >= peak / 4) ?? 10) * unit);
        const ticks = Math.max(1, Math.ceil(peak / step)), ceiling = ticks * step;
        const maxLeftLabel = currency ? formatAxisMoney(ceiling, moneyUnit) : formatTokens(ceiling);
        const left = Math.max(52, Math.min(76, maxLeftLabel.length * 8 + 16));

        const maxCost = points.reduce((m, p) => Math.max(m, safeNonNeg(p.cost)), 0);
        const scale = 10 ** Math.floor(Math.log10(Math.max(1e-12, (maxCost || 1) / ticks)));
        const costStep = Math.max(1e-12, Math.ceil((maxCost || 1) / ticks / scale) * scale);
        const maxRightLabel = symbol ? formatAxisMoney(costStep * ticks, symbol) : '';
        const right = symbol ? Math.max(54, Math.min(78, maxRightLabel.length * 8 + 16)) : 10;

        const top = 14, bottom = Math.max(top + 1, size.height - 26);
        const width = Math.max(1, size.width - left - right), slot = width / points.length;
        const maxGapWidth = Math.max(1, slot - (slot >= 4 ? 1.2 : slot >= 2.4 ? 0.6 : 0.25));
        const barWidth = r2(Math.min(36, Math.min(maxGapWidth, Math.max(1.5, slot * (symbol ? 0.62 : 0.72)))));
        const stride = Math.max(1, Math.ceil((hourly ? 46 : 64) / slot));
        const x = (i: number) => r2(left + (i + 0.5) * slot);
        const clampY = (val: number) => r2(Math.min(bottom, Math.max(top, Number.isFinite(val) ? val : bottom)));
        const y = (value: number) => clampY(bottom - (bottom - top) * safeNonNeg(value) / ceiling);
        const cy = (amount: number) => clampY(bottom - (bottom - top) * safeNonNeg(amount) / (costStep * ticks));

        const finiteAt = (accessor: (i: number) => number | null | undefined) => (i: number) => {
            const v = accessor(i);
            return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
        };

        const slopeOf = (accessor: (i: number) => number | null) => (i: number) => {
            const prev = accessor(i - 1), here = accessor(i), next = accessor(i + 1);
            if (prev == null || here == null || next == null) return 0;
            const a = here - prev, b = next - here;
            return a * b > 0 ? (2 * a * b) / (a + b) : 0;
        };

        const buildCurve = (rawAccessor: (i: number) => number | null | undefined, mapY: (v: number) => number) => {
            const accessor = finiteAt(rawAccessor);
            const slope = slopeOf(accessor);
            const strokeParts: string[] = [];
            const areaParts: string[] = [];
            let segStart = -1;
            let segEnd = -1;
            let segCmd = '';
            const flushArea = () => {
                if (segStart >= 0 && segEnd > segStart) {
                    areaParts.push(`${segCmd} L${x(segEnd)} ${bottom} L${x(segStart)} ${bottom} Z`);
                }
                segStart = -1;
                segEnd = -1;
                segCmd = '';
            };
            for (let i = 0; i < points.length; i++) {
                const here = accessor(i);
                if (here == null) {
                    flushArea();
                    continue;
                }
                const prev = i > 0 ? accessor(i - 1) : null;
                if (prev == null) {
                    flushArea();
                    const move = `M${x(i)} ${mapY(here)}`;
                    strokeParts.push(move);
                    segStart = i;
                    segEnd = i;
                    segCmd = move;
                } else {
                    const c1y = clampY(mapY(prev + slope(i - 1) / 3));
                    const c2y = clampY(mapY(here - slope(i) / 3));
                    const curve = `C${r2(x(i - 1) + slot / 3)} ${c1y} ${r2(x(i) - slot / 3)} ${c2y} ${x(i)} ${mapY(here)}`;
                    strokeParts.push(curve);
                    segEnd = i;
                    segCmd += ' ' + curve;
                }
            }
            flushArea();
            return { stroke: strokeParts.join(' '), area: areaParts.join(' ') };
        };

        const primaryCurve = line ? buildCurve(i => points[i]?.value, y) : { stroke: '', area: '' };
        const feeCurve = symbol ? buildCurve(i => points[i]?.cost, cy) : { stroke: '', area: '' };

        return {
            left, top, bottom, width, slot, step, ticks, barWidth, stride, x, y, cy, costStep, peak,
            linePath: primaryCurve.stroke,
            lineArea: primaryCurve.area,
            costPath: feeCurve.stroke,
            costArea: feeCurve.area,
        };
    }, [points, size, currency, line, hourly, symbol]);

    const feeFillId = `fee-fill-${gradientId}`;
    const lineFillId = `line-fill-${gradientId}`;

    // Memoize static SVG layers so pointer scrubbing over 300+ bars only reconciles the active overlay.
    const staticLayers = useMemo(() => {
        if (!geometry) return null;
        const { left, bottom, width, step, ticks, barWidth, stride, x, y, cy, linePath, lineArea, costPath, costArea, costStep, peak } = geometry;
        const strokeWidth = points.length > 100 ? 1.45 : points.length > 45 ? 1.8 : 2.1;
        const lowVar = symbol ? 'var(--chart-bar-low, var(--heat0))' : 'var(--chart-bar-single-low, var(--heat0))';
        const highVar = symbol ? 'var(--chart-bar-high, var(--chart-1))' : 'var(--chart-bar-single-high, var(--foreground))';
        const rx = Math.min(3, barWidth / 2);

        return (
            <>
                <defs>
                    {costArea && (
                        <linearGradient id={feeFillId} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--fee-color)" stopOpacity="0.14" />
                            <stop offset="80%" stopColor="var(--fee-color)" stopOpacity="0.02" />
                            <stop offset="100%" stopColor="var(--fee-color)" stopOpacity="0" />
                        </linearGradient>
                    )}
                    {lineArea && (
                        <linearGradient id={lineFillId} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={currency ? 'var(--fee-color)' : 'var(--chart-1)'} stopOpacity="0.14" />
                            <stop offset="100%" stopColor={currency ? 'var(--fee-color)' : 'var(--chart-1)'} stopOpacity="0" />
                        </linearGradient>
                    )}
                </defs>
                {Array.from({ length: ticks + 1 }, (_, i) => (
                    <g key={i}>
                        <line
                            x1={left}
                            x2={left + width}
                            y1={y(i * step)}
                            y2={y(i * step)}
                            className={i === 0 ? 'chart-baseline' : 'chart-gridline'}
                        />
                        {symbol && costPath && (
                            <text x={left + width + 10} y={y(i * step)} dominantBaseline="middle" className="chart-axis-fee">
                                {formatAxisMoney(i * costStep, symbol)}
                            </text>
                        )}
                        <text x={left - 10} y={y(i * step)} textAnchor="end" dominantBaseline="middle">
                            {currency ? formatAxisMoney(i * step, moneyUnit) : formatTokens(i * step)}
                        </text>
                    </g>
                ))}
                {lineArea && <path d={lineArea} fill={`url(#${lineFillId})`} className="chart-area-fill" />}
                {costArea && <path d={costArea} fill={`url(#${feeFillId})`} className="chart-area-fill" />}
                {points.map((p, i) => (
                    <g key={p.day}>
                        {!line && p.value !== null && Number.isFinite(p.value) && (() => {
                            const val = safeNonNeg(p.value);
                            const ratio = Math.sqrt(Math.min(1, val / Math.max(peak, 1e-12)));
                            const fill = `color-mix(in srgb, ${lowVar}, ${highVar} ${(16 + ratio * 84).toFixed(1)}%)`;
                            const topY = y(val);
                            return (
                                <rect
                                    className="chart-bar-rect"
                                    style={{ fill }}
                                    x={r2(x(i) - barWidth / 2)}
                                    y={topY}
                                    width={barWidth}
                                    height={r2(Math.max(val > 0 ? 2 : 0, bottom - topY))}
                                    rx={r2(rx)}
                                />
                            );
                        })()}
                        {i % stride === 0 && (
                            <text x={x(i)} y={bottom + 17} textAnchor="middle" className="chart-axis-x">
                                {hourly || p.day.length === 7 ? p.day : p.day.slice(5)}
                            </text>
                        )}
                    </g>
                ))}
                {linePath && (
                    <path
                        d={linePath}
                        fill="none"
                        stroke={currency ? 'var(--fee-color)' : 'var(--chart-1)'}
                        strokeWidth={strokeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                )}
                {costPath && (
                    <path
                        d={costPath}
                        fill="none"
                        stroke="var(--fee-color)"
                        strokeWidth={strokeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                )}
                {symbol && points.map((p, i) => {
                    if (p.cost == null) return null;
                    const isolated = points[i - 1]?.cost == null && points[i + 1]?.cost == null;
                    if (!isolated) return null;
                    return (
                        <g key={p.day} className="chart-active-dot">
                            <circle cx={x(i)} cy={cy(p.cost)} r={3.2} fill="var(--fee-color)" stroke="var(--card)" strokeWidth={1.8} />
                        </g>
                    );
                })}
            </>
        );
    }, [geometry, points, currency, line, hourly, symbol, feeFillId, lineFillId]);

    if (!geometry || !size) return <div className={'usage-bars ' + className} ref={host} role="img" aria-label={name} aria-busy={!size} />;
    const { left, top, bottom, slot, barWidth, x, y, cy } = geometry;
    const selected = Math.min(active ?? points.length - 1, points.length - 1), point = points[selected];
    const pointAt = (e: React.MouseEvent<SVGSVGElement>) => Math.max(0, Math.min(points.length - 1,
        Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - left) / slot)));
    const onLeftHalf = x(selected) < size.width / 2;
    const maxOffset = Math.max(8, size.width - 210);
    const tooltipStyle = onLeftHalf
        ? { left: Math.max(8, Math.min(maxOffset, x(selected) + 12)) }
        : { right: Math.max(8, Math.min(maxOffset, size.width - x(selected) + 12)) };

    return (
        <div className={'usage-bars ' + className} ref={host} data-hovering={active !== null ? 'true' : undefined} onBlur={e => {
            if (!e.currentTarget.contains(e.relatedTarget)) { setKeyboard(null); setPointer(null); }
        }}>
            <svg
                width="100%"
                height="100%"
                data-keyboard={keyboard !== null || undefined}
                role="slider"
                tabIndex={0}
                aria-label={name + '，方向键查看各期'}
                aria-valuemin={1}
                aria-valuemax={points.length}
                aria-valuenow={selected + 1}
                aria-valuetext={point.day + '，' + point.label}
                onFocus={e => {
                    if (e.currentTarget.matches(':focus-visible')) setKeyboard(index => index ?? points.length - 1);
                }}
                data-drillable={onDay ? true : undefined}
                onPointerDown={e => {
                    setKeyboard(null);
                    setPointer(pointAt(e));
                }}
                onClick={onDay ? e => {
                    // A completed click or tap opens the day. Scrolling must never navigate.
                    const index = e.detail === 0 ? selected : pointAt(e);
                    onDay(points[index].day);
                } : undefined}
                onPointerMove={e => setPointer(pointAt(e))}
                onPointerLeave={() => setPointer(null)}
                onPointerCancel={() => setPointer(null)}
                onKeyDown={e => {
                    if (onDay && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        if (!e.repeat) onDay(point.day);
                        return;
                    }
                    if (e.key === 'Escape') { setKeyboard(null); setPointer(null); return; }
                    const current = Math.min(keyboard ?? selected, points.length - 1);
                    const index = e.key === 'Home' ? 0 : e.key === 'End' ? points.length - 1 : e.key === 'ArrowLeft' ? current - 1 : e.key === 'ArrowRight' ? current + 1 : null;
                    if (index !== null) {
                        e.preventDefault();
                        setPointer(null);
                        setKeyboard(Math.max(0, Math.min(index, points.length - 1)));
                    }
                }}
            >
                {active !== null && (
                    <rect
                        className="chart-hover-band"
                        x={left + selected * slot}
                        y={top}
                        width={slot}
                        height={bottom - top}
                        rx={4}
                    />
                )}
                {staticLayers}
                {active !== null && !line && point.value !== null && Number.isFinite(point.value) && (
                    <rect
                        className="chart-bar-rect"
                        data-active="true"
                        style={{ fill: 'var(--chart-bar-active)' }}
                        x={r2(x(selected) - barWidth / 2)}
                        y={y(point.value)}
                        width={barWidth}
                        height={r2(Math.max(safeNonNeg(point.value) > 0 ? 2 : 0, bottom - y(point.value)))}
                        rx={r2(Math.min(3, barWidth / 2))}
                    />
                )}
                {active !== null && (
                    <line
                        className="chart-cursor-line"
                        x1={x(selected)}
                        x2={x(selected)}
                        y1={top}
                        y2={bottom}
                        strokeDasharray="3 3"
                    />
                )}
                {line && point.value !== null && (points.length === 1 || active !== null) && (
                    <g className="chart-active-dot">
                        <circle cx={x(selected)} cy={y(point.value)} r={7} fill={currency ? 'var(--fee-color)' : 'var(--chart-1)'} opacity={0.22} />
                        <circle cx={x(selected)} cy={y(point.value)} r={3.5} fill={currency ? 'var(--fee-color)' : 'var(--chart-1)'} stroke="var(--card)" strokeWidth={1.8} />
                    </g>
                )}
                {symbol && active !== null && point.cost != null && (
                    <g className="chart-active-dot">
                        <circle cx={x(selected)} cy={cy(point.cost)} r={8} fill="var(--fee-color)" opacity={0.22} />
                        <circle cx={x(selected)} cy={cy(point.cost)} r={4} fill="var(--fee-color)" stroke="var(--card)" strokeWidth={1.8} />
                    </g>
                )}
            </svg>
            {active !== null && (
                <div
                    aria-hidden="true"
                    className="usage-bar-tooltip"
                    style={tooltipStyle}
                >
                    <b>{point.day}</b>
                    {point.lines ? point.lines.map((label, i) => <span key={i}>{label}</span>) : <span>{point.label}</span>}
                </div>
            )}
        </div>
    );
});

const hourLabels = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0') + ':00');

export const HourlyChart = memo(function HourlyChart({ hours }: { hours: number[] }) {
    const points = useMemo(() => hourLabels.map((day, i) => {
        const value = hours[i] ?? 0;
        return { day, value, label: exact(value) + ' Token' };
    }), [hours]);
    return <ReportPlot points={points} name="每小时用量" hourly className="journal-hour-chart" />;
});
