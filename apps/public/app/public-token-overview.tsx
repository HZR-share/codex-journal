'use client';
import {labelText} from '../lib/locale';
import {memo,useCallback,useMemo,useState,type ReactNode} from 'react';
import {canRestoreJournalTab,readTabCache,writeTabCache} from '../lib/tab-cache';
import {validUsageFilters} from '../lib/usage-cache';
import {resolveUsageRange,UsageHeading,useUsageDay,openUsageDay,UsageDashboard,UsageRangeControls,type UsagePreset,type FeeTotal,type UsageDay} from '../components/journal-shared';
import {dayKey} from '../lib/calendar';
export type PublicDayUsage={input:number;output:number;cached:number|null;reasoning:number|null};
type Day={day:string;tokens:number;billing?:FeeTotal;models?:{name:string;tokens:number;cnyPico:string|null;unpricedTokens:number}[];usage?:PublicDayUsage};
type UsageRange={preset:UsagePreset;from:string;to:string};
const USAGE_RANGE_KEY='codex-journal:public-usage-range:v1';
const DEFAULT_RANGE:UsageRange={preset:'all',from:'',to:''};
const ZERO_BIGINT=BigInt(0);

export const PublicTokenOverview=memo(function PublicTokenOverview({
    days,loading,actions,initialDetailDay,today:todayProp,clientNavigation=false,
}:{days:Day[];initialDetailDay?:string;loading:boolean;actions?:ReactNode;today?:string;clientNavigation?:boolean}) {
    const [savedRange,setRange]=useState<UsageRange>(()=>{
        const saved=canRestoreJournalTab(clientNavigation)?readTabCache(USAGE_RANGE_KEY,validUsageFilters):null;
        return saved?{preset:saved.preset as UsagePreset,from:saved.from,to:saved.to}:DEFAULT_RANGE;
    });
    const handleRangeChange=useCallback((next:UsageRange)=>{
        setRange(next);
        writeTabCache(USAGE_RANGE_KEY,{...next,source:'all',project:'',model:'',offset:0});
    },[]);
    const today=todayProp??dayKey();
    const detailDay=useUsageDay(today,initialDetailDay);
    const range=detailDay ? {preset:'custom' as const,from:detailDay,to:detailDay} : resolveUsageRange(savedRange,today);
    const invalidRange=!!range.from&&!!range.to&&range.from>range.to;
    const {usage,fee,models}=useMemo(()=>{
        if(invalidRange)return {models:[],usage:[] as UsageDay[],fee:undefined as FeeTotal|undefined};
        const usageList:UsageDay[]=[];
        const daily=[];
        const counts=new Map<string,number>();
        let usd=ZERO_BIGINT,cny=ZERO_BIGINT,pricedTokens=0,unpricedTokens=0,cnyTokens=0;
        for(const d of days){
            if(d.day>today)continue;
            if(range.from&&d.day<range.from)continue;
            if(range.to&&d.day>range.to)continue;
            usageList.push({
                day:d.day,
                tokens:d.tokens,
                input:d.usage?.input??null,
                output:d.usage?.output??null,
                cached:d.usage?.cached??null,
                reasoning:d.usage?.reasoning??null,
            });
            for(const row of d.models??[]) counts.set(row.name,(counts.get(row.name)??0)+row.tokens);
            const f=d.billing;
            if(f){
                daily.push({...f,day:d.day});
                usd+=BigInt(f.usdPico);
                cny+=BigInt(f.cnyPico);
                pricedTokens+=f.pricedTokens;
                unpricedTokens+=f.unpricedTokens;
                cnyTokens+=f.cnyTokens;
            }else{
                daily.push({day:d.day,usdPico:'0',cnyPico:'0',pricedTokens:0,cnyTokens:0,unpricedTokens:d.tokens});
                unpricedTokens+=d.tokens;
            }
        }
        return {
            usage:usageList,
            models:Array.from(counts,([name,total])=>({name,total})),
            fee:usageList.length
                ? {daily,modelFees:range.from===range.to && range.from ? days.find(d=>d.day===range.from)?.models : undefined,usdPico:String(usd),cnyPico:String(cny),pricedTokens,unpricedTokens,cnyTokens}
                : undefined,
        };
    },[days,range.from,range.to,today,invalidRange]);
    return <section className="usage-workspace" aria-label={labelText('用量与费用')}>
        <UsageHeading actions={actions}/>
        <UsageRangeControls {...range} detailDay={detailDay} today={today} onChange={handleRangeChange}/>
        <UsageDashboard onDay={openUsageDay} detailDay={detailDay} models={models} days={usage}
            loading={loading} error={invalidRange?'开始日期不能晚于结束日期。':''} fee={fee}/>
    </section>;
});
