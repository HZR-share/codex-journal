'use client';
import {labelText,language} from '../lib/locale';
import { memo, useCallback, useMemo, useState } from 'react';
import type { DatePickerProps } from './journal-shared';
import { calendarSelectionDay } from './journal-shared';
import { JournalButton } from './journal-controls';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { Calendar as ShadcnCalendar } from './ui/calendar';
import { Popover, PopoverTrigger, PopoverContent } from './ui/popover';
import { enUS, zhCN } from 'react-day-picker/locale';

const localDate = (day: string) => new Date(day + 'T12:00:00');


const CalendarDatePicker = memo(function CalendarDatePicker({
    value, today, onChange, label, min = '2000-01-01', max = today, allowClear = false, initialOpen = false,
}: DatePickerProps & { initialOpen?: boolean }) {
    const [open, setOpen] = useState(initialOpen);
    const selected = useMemo(() => (value ? localDate(value) : undefined), [value]);
    const todayDate = useMemo(() => localDate(today), [today]);
    const disabledMatchers = useMemo(() => [{ before: localDate(min) }, { after: localDate(max) }], [min, max]);
    const select = useCallback((day: string) => {
        onChange(day);
        setOpen(false);
    }, [onChange]);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <JournalButton className="button journal-date-trigger" aria-label={value ? `${label}，${value.replaceAll('-', ' / ')}` : label}>
                    <CalendarDays size={14} />
                    <span>{value ? value.replaceAll('-', ' / ') : label}</span>
                    <ChevronDown size={13} />
                </JournalButton>
            </PopoverTrigger>
            <PopoverContent className="journal-date-popover" side="bottom" align="center" sideOffset={8} collisionPadding={12} sticky="always" aria-label={label + '日历'}>
                <ShadcnCalendar
                    className="journal-date-calendar"
                    fixedWeeks
                    mode="single"
                    selected={selected}
                    defaultMonth={selected ?? todayDate}
                    today={todayDate}
                    locale={language==='en-US'?enUS:zhCN}
                    weekStartsOn={1}
                    captionLayout="dropdown"
                    startMonth={localDate(min)}
                    endMonth={todayDate}
                    disabled={disabledMatchers}
                    onSelect={day => { if (day) select(calendarSelectionDay(day)); }}
                    autoFocus
                />
                <div className="journal-date-footer">
                    {allowClear && <JournalButton className="button" onClick={() => select('')}>清除</JournalButton>}
                    <JournalButton className="button" disabled={today < min || today > max} onClick={() => select(today)}>{labelText('今天')}</JournalButton>
                </div>
            </PopoverContent>
        </Popover>
    );
});

export default CalendarDatePicker;
