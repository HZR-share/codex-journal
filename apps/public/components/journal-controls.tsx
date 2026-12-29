'use client';
import * as React from 'react';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Checkbox } from './ui/checkbox';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { cn } from '../lib/utils';

/** Presentation-only controls. Neither Site's data adapters belong in this module. */
export function JournalButton({ className = '', title, ...props }: React.ComponentProps<typeof Button>) {
    const tokens = className ? className.split(/\s+/).filter(Boolean) : [];
    const primary = tokens.includes('primary');
    const ordinary = tokens.includes('button');
    const icon = tokens.includes('icon-button');
    const filtered = tokens.filter(c => c !== 'button' && c !== 'primary' && c !== 'subtle').join(' ');
    // Let the layout own grid cells and navigation rows. Actions can grow with
    // their labels without stretching the calendar or the timeline hit areas.
    const item = tokens.some(c => ['nav-item', 'project-link', 'catalog-title', 'task-row', 'calendar-day', 'week-day'].includes(c));
    const control = (
        <Button
            type="button"
            variant={primary ? 'default' : ordinary ? 'outline' : 'ghost'}
            size={icon ? 'icon-sm' : 'sm'}
            data-journal-control={icon ? 'icon' : item ? 'item' : 'action'}
            className={cn('journal-button', filtered)}
            {...props}
        />
    );
    return title ? <TooltipProvider><Tooltip><TooltipTrigger asChild>{control}</TooltipTrigger><TooltipContent>{title}</TooltipContent></Tooltip></TooltipProvider> : control;
}

type OptionProps = {
    value?: string | number;
    children?: React.ReactNode;
    disabled?: boolean;
};
const emptyValue = '__journal_empty_selection__';

/** Adapts existing controlled filters to Radix Select without altering filter state. */
export function JournalSelect({ children, value, onChange, className, 'aria-label': label, disabled, id }: Omit<React.ComponentProps<'select'>, 'value' | 'onChange' | 'multiple'> & {
    value?: string | number;
    onChange?: (event: {
        target: {
            value: string;
        };
    }) => void;
}) {
    const options = React.Children.toArray(children).filter(React.isValidElement) as React.ReactElement<OptionProps>[];
    const selected = options.find(o => String(o.props.value ?? o.props.children ?? '') === String(value ?? ''));
    return (
        <Select value={String(value ?? '') || emptyValue} onValueChange={v => onChange?.({ target: { value: v === emptyValue ? '' : v } })} disabled={disabled}>
            <SelectTrigger id={id} aria-label={label} title={typeof selected?.props.children === 'string' ? selected.props.children : undefined} className={cn('journal-select', className)}>
                <SelectValue>{selected?.props.children}</SelectValue>
            </SelectTrigger>
            <SelectContent position="popper" className="journal-options" collisionPadding={10}>
                {options.map((o, i) => {
                    const v = String(o.props.value ?? o.props.children ?? '');
                    return <SelectItem key={v || i} value={v || emptyValue} disabled={o.props.disabled}>{o.props.children}</SelectItem>;
                })}
            </SelectContent>
        </Select>
    );
}

export function JournalCheckbox({ checked, onChange, type, ...props }: Omit<React.ComponentProps<typeof Checkbox>, 'onChange' | 'onCheckedChange' | 'type'> & {
    type?: string;
    onChange?: (event: {
        target: {
            checked: boolean;
        };
    }) => void;
}) {
    void type;
    return <Checkbox checked={checked} onCheckedChange={v => onChange?.({ target: { checked: v === true } })} {...props} />;
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

export function JournalTabs<T extends string>({ value, onChange, onReselect, items, label, panelId }: {
    value: T;
    onChange: (value: T) => void;
    onReselect?: (value: T) => void;
    items: {
        value: T;
        label: string;
        icon?: React.ReactNode;
    }[];
    label: string;
    panelId?: string;
}) {
    const listRef = React.useRef<HTMLDivElement>(null);
    useIsomorphicLayoutEffect(() => {
        const node = listRef.current;
        if (!node) return;
        let raf = 0;
        let cancelled = false;
        let lastRect = '';
        const measure = () => {
            if (cancelled) return;
            const active = node.querySelector<HTMLElement>('[data-state="active"]');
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
    }, [value, items.length]);
    return (
        <Tabs value={value} onValueChange={v => onChange(v as T)}>
            <TabsList ref={listRef} className="journal-tabs sliding-track" aria-label={label}>
                {items.map(i => (
                    <TabsTrigger key={i.value} value={i.value} onClick={() => { if (i.value === value) onReselect?.(i.value); }} aria-controls={value === i.value ? panelId : undefined}>
                        {i.icon}{i.label}
                    </TabsTrigger>
                ))}
            </TabsList>
        </Tabs>
    );
}
