import type {billingReport} from './billing-report';
import type {BillingTotal} from './billing-core';
import type {LiveFx} from './live-fx';
import {readTabCache} from './tab-cache';

export type BillingReport=Awaited<ReturnType<typeof billingReport>>;
export const defaultBillingQuery='source=all&from=&to=&project=&model=&offset=0';
export const billingCacheScope='private-billing';

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const amount = (value: unknown) => typeof value === 'string' && /^\d{1,40}$/.test(value);

export function validTotal(value: unknown): value is BillingTotal {
 const total = value as Partial<BillingTotal> | null;
 return !!total && amount(total.usdPico) && amount(total.cnyPico)
  && count(total.pricedTokens) && count(total.unpricedTokens) && count(total.cnyTokens);
}
export function validBillingReport(value: unknown): value is BillingReport {
 const report = value as Partial<BillingReport> | null;
 if (!report || !validTotal(report.summary) || !count(report.revision) || !count(report.taskCount)) return false;
 return Array.isArray(report.trend) && report.trend.every(row => row && typeof row.day === 'string' && validTotal(row))
  && Array.isArray(report.coverage) && report.coverage.every(row => row && typeof row.start === 'string' && typeof row.end === 'string')
  && [report.models, report.projects].every(rows => Array.isArray(rows)
   && rows.every(row => row && typeof row.name === 'string' && validTotal(row.total)))
  && Array.isArray(report.tasks) && report.tasks.every(row => row && validTotal(row.cost))
  && Array.isArray(report.availableModels) && report.availableModels.every(model => typeof model === 'string')
  && (report.availablePriceModels === undefined || (Array.isArray(report.availablePriceModels)
   && report.availablePriceModels.every(model => typeof model === 'string')))
  && (report.nextOffset === null || count(report.nextOffset));
}

type OverviewFallback={fee:BillingTotal;liveFx?:LiveFx;hasRecords:boolean};
export function readBillingOverview(){
 const overview=readTabCache('codex-journal:private-overview:v1',(value):value is {query:string;data:OverviewFallback}=>{
  const entry=value as {query?:string;data?:OverviewFallback}|null;
  return entry?.query==='source=all'&&validTotal(entry.data?.fee);
 });
 return overview?.data;
}
