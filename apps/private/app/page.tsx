import {headers} from 'next/headers';
import {readDay} from '../lib/reading-day';
import {initialReadingWithinBudget,skipInitialJournalReads} from '../lib/initial-reading';
import {loadHomeMetadata,loadWorkspaceMetadata} from '../lib/projects';
import {billingReport,overviewReport,type OverviewPayload} from '../lib/billing-report';
import {defaultBillingQuery,type BillingReport} from '../lib/billing-client-cache';
import type {BillingTotal} from '../lib/billing-core';
import {usageReport} from '../lib/usage-report';
import {ProjectsPanel, PublicPanel, UsagePanel} from './workspace-panels';
import {BillingPanel} from './billing-panel';
import Journal from './journal-client';
import {dayKey} from '../lib/journal';
import {journalLocation,journalSearchParams} from '../lib/journal-location';
export const dynamic='force-dynamic';
const SSR_BUDGET_MS=250;
export default async function Home({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
    const initialDay=dayKey();
    const initialLocation=journalLocation(journalSearchParams(await searchParams),initialDay,['journal','projects','usage','billing','settings'] as const,{public:'settings'});
    const panels={projects:ProjectsPanel, settings:PublicPanel, usage:UsagePanel, billing:BillingPanel};
    const page=initialLocation.page;
    const initialPanels=page==='journal'?{}:{[page]:panels[page]};
    let initialReading=null;
    let initialHome=null;
    let initialWorkspace=null;
    let initialOverview:OverviewPayload|null=null;
    let initialOverviewStale=false;
    let initialBilling:BillingReport|null=null;
    let initialUsage:Awaited<ReturnType<typeof usageReport>>|null=null;
    let initialUsageFee:BillingTotal|null=null;
    const usageQuery=initialLocation.detailDay
        ? 'source=all&from='+initialLocation.detailDay+'&to='+initialLocation.detailDay
        : 'source=all&to='+initialDay;
    let initialUsageFeeNeedsRefresh=false;
    const skipReads=skipInitialJournalReads(await headers());
    if(!skipReads&&page==='journal'){
        const [reading,home,overview]=await Promise.all([
            initialReadingWithinBudget(readDay(initialLocation.date).catch(()=>null),SSR_BUDGET_MS),
            initialReadingWithinBudget(loadHomeMetadata().catch(()=>null),SSR_BUDGET_MS),
            initialReadingWithinBudget(overviewReport(new URLSearchParams({source:'all'}),{preferCachedFx:true}).catch(()=>null),SSR_BUDGET_MS),
        ]);
        initialReading=reading;
        initialHome=home;
        if(overview && 'days' in overview.payload){
            initialOverview=overview.payload;
            initialOverviewStale=overview.fxStale;
        }
    }else if(!skipReads){
        const [workspace,billing,usage,fee]=await Promise.all([
            initialReadingWithinBudget(loadWorkspaceMetadata().catch(()=>null),SSR_BUDGET_MS),
            page==='billing'?initialReadingWithinBudget(billingReport(new URLSearchParams(defaultBillingQuery),{preferCachedFx:true}).catch(()=>null),SSR_BUDGET_MS):null,
            page==='usage'?initialReadingWithinBudget(usageReport(new URLSearchParams('view=report&'+usageQuery+'&offset=0')).catch(()=>null),SSR_BUDGET_MS):null,
            page==='usage'?initialReadingWithinBudget(overviewReport(new URLSearchParams(usageQuery),{feeOnly:true,preferCachedFx:true}).catch(()=>null),SSR_BUDGET_MS):null,
        ]);
        initialWorkspace=workspace;
        initialBilling=billing;
        initialUsage=usage;
        initialUsageFee=fee?.payload.fee??null;
        initialUsageFeeNeedsRefresh=fee?.fxStale??false;
    }
    return <>
        {!initialHome && !initialWorkspace && <link rel="preload" as="fetch" crossOrigin="anonymous" href={page==='journal'?'/api/data?scope=home':'/api/data?scope=workspace'}/>}
        {page==='journal' && !initialOverview && <link rel="preload" as="fetch" crossOrigin="anonymous" href="/api/overview?source=all"/>}
        {page==='journal' && !initialReading && <link rel="preload" as="fetch" crossOrigin="anonymous" href={'/api/notes?day='+initialLocation.date}/>}
        {page==='settings' && <link rel="preload" as="fetch" crossOrigin="anonymous" href="/api/publications"/>}
        {page==='billing' && !initialBilling && <link rel="preload" as="fetch" crossOrigin="anonymous" href={'/api/billing?'+defaultBillingQuery}/>}
        {page==='usage' && !initialUsage && <link rel="preload" as="fetch" crossOrigin="anonymous" href={'/api/usage?view=report&'+usageQuery+'&offset=0'}/>}
        {page==='usage' && !initialUsageFee && <link rel="preload" as="fetch" crossOrigin="anonymous" href={'/api/overview?view=fee&'+usageQuery}/>}
        <Journal
            initialReading={initialReading}
            initialHome={initialHome}
            initialWorkspace={initialWorkspace}
            initialOverview={initialOverview}
            initialOverviewStale={initialOverviewStale}
            initialBilling={initialBilling}
            initialUsage={initialUsage}
            initialUsageFee={initialUsageFee}
            initialUsageFeeNeedsRefresh={initialUsageFeeNeedsRefresh}
            initialDay={initialDay}
            initialLocation={initialLocation}
            initialPanels={initialPanels}
        />
    </>;
}
