import {headers} from 'next/headers';
import {env} from 'cloudflare:workers';
import {initialReadingWithinBudget,skipInitialJournalReads} from '../lib/initial-reading';
import {readCalendarSnapshot,dashboardCalendar,dashboardETag} from '../lib/public-calendar';
import {isFxFresh,type LiveFx} from '../lib/live-fx';
import {calendarFx} from '../lib/calendar-fx';
import Journal from './journal-client';
import {dayKey} from '../lib/calendar';
import {journalLocation,journalSearchParams} from '../lib/journal-location';
export const dynamic='force-dynamic';
const SSR_BUDGET_MS=250;
const UNAVAILABLE_FX:LiveFx={rate:null,asOf:null,checkedAt:'',kind:'unavailable',marketSession:'interbank_closed',stale:true,delaySeconds:0};

async function loadPublicDashboardForSsr(){
    const [{version,base},cachedFx]=await Promise.all([
        readCalendarSnapshot(env.DB!),
        calendarFx.load().catch(()=>null),
    ]);
    const hasRate=Boolean(cachedFx?.rate);
    const liveFx=hasRate?cachedFx!:UNAVAILABLE_FX;
    const fxStale=!hasRate||!isFxFresh(cachedFx);
    return {calendar:dashboardCalendar(base,liveFx),etag:dashboardETag(version,liveFx.rate),fxStale};
}

export default async function Home({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
    const initialDay=dayKey();
    const initialLocation=journalLocation(journalSearchParams(await searchParams),initialDay,['journal','usage'] as const, {tokens:'usage'});
    const skipReads=skipInitialJournalReads(await headers());
    const dashboard=skipReads?null:await initialReadingWithinBudget(loadPublicDashboardForSsr().catch(()=>null),SSR_BUDGET_MS);
    const initialCalendar=dashboard?.calendar??null;
    const initialCalendarStale=dashboard?.fxStale??false;
    return <>
        {!initialCalendar && <link rel="preload" as="fetch" crossOrigin="anonymous" href="/api/calendar?view=dashboard"/>}
        <Journal
            initialCalendar={initialCalendar}
            initialCalendarStale={initialCalendarStale}
            initialCalendarETag={dashboard?.etag ?? null}
            initialDay={initialDay}
            initialLocation={initialLocation}
        />
    </>;
}
