import {timeZone} from './preferences.ts';
const reportDayFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:timeZone});
export type JournalLocation<Page extends string = string> = {page:Page;date:string;detailDay?:string;view:'month'|'week'|'day'};
export function journalLocation<Page extends string>(query:URLSearchParams,today:string,pages:readonly Page[],aliases?:Readonly<Record<string,Page>>):JournalLocation<Page> {
    const day=query.get('date'),view=query.get('view'),requested=query.get('page');
    const page=requested&&Object.hasOwn(aliases??{},requested)?aliases![requested]:requested;
    const valid=!!day&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&day>='2000-01-01'&&day<=today&&!Number.isNaN(Date.parse(day+'T00:00:00Z'))&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day;
    return {...(valid && page==='usage' && query.get('detail')==='1' ? {detailDay:day} : {}),page:pages.includes(page as Page)?page as Page:pages[0],date:valid?day:today,view:view==='day'||view==='week'?view:'month'};
}
export function journalSearchParams(values:Record<string,string|string[]|undefined>) {
    return new URLSearchParams(Object.entries(values).flatMap(([name,value])=>typeof value==='string'?[[name,value]]:Array.isArray(value)&&value[0]?[[name,value[0]]]:[]));
}

/** Normalize aliases/defaults on entry and popstate without erasing forward history. */
export function syncJournalAddress(next: JournalLocation, replace: boolean, state: unknown = null) {
    const url = new URL(window.location.href);
    // A report drill-down owns its date until another section is opened.
    if (next.page === 'usage' && url.searchParams.get('page') === 'usage' && url.searchParams.get('detail') === '1') {
        const entry = journalLocation(url.searchParams, reportDayFormat.format(new Date()), ['journal','usage']);
        if (entry.detailDay) return;
    }
    url.searchParams.delete('detail');
    url.searchParams.set('page', next.page);
    url.searchParams.set('date', next.date);
    url.searchParams.set('view', next.view);
    if (url.href === window.location.href) return;
    try {
        if (replace) window.history.replaceState(window.history.state, '', url);
        else window.history.pushState(state, '', url);
    } catch { /* Restricted webviews or history rate limits should not break navigation. */ }
}
