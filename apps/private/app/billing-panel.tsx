'use client';
import {labelText,language} from '../lib/locale';
import {amountOf,pricedCount,unit as moneyUnit,useCny} from '../lib/presentation';
import {timeZone} from '../lib/preferences';
import {readJournal} from '../lib/journal-request';
import {usageSources,usageSourceLabel,previousScope} from '../lib/usage-source';
import type {ReportFilters} from '../lib/report-export';
import {memo,useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {JournalButton,JournalSelect} from '../components/journal-controls';
import {ArrowLeft,Banknote,Coins,CheckCheck} from 'lucide-react';
import {Input} from '../components/ui/input';
import {Card} from '../components/ui/card';
import {JournalPageHeading,UsageRangeControls,resolveUsageRange,FxNotice,OverviewMetric,formatTokens,FeeTrend,feeMoney,useSlidingIndicator,type FeeTotal,type UsagePreset} from '../components/journal-shared';
import {Table,TableHeader,TableBody,TableRow,TableHead,TableCell} from '../components/ui/table';
import {dayKey,fmt} from '../lib/journal';
import type {BillingConfig,Price} from '../lib/billing-core';
import {billingCacheScope,defaultBillingQuery,readBillingOverview,validBillingReport,type BillingReport as Report} from '../lib/billing-client-cache';
import {canRestoreJournalTab} from '../lib/tab-cache';
import {readUsageCache,writeUsageCache} from '../lib/usage-cache';
import type {PrefetchFetch,Project} from './workspace-panels';
type Preview={fingerprint:string;before:FeeTotal;after:FeeTotal;affectedTokens:number};
const detailTabs = [
 {id:'daily',label:labelText('每日记录')},
 {id:'ranking',label:labelText('项目与模型')},
 {id:'activity',label:labelText('活动明细')},
] as const;
const exactCountFmt = new Intl.NumberFormat(language);
const emptySubscribe=()=>()=>{};

function FeeCells({total}:{total:FeeTotal}) {
 return <TableCell className="mono">{pricedCount(total)?moneyUnit+feeMoney(amountOf(total)):'—'}</TableCell>;
}
async function api<T>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
    const decode = async (response: Response) => {
        const text = await response.text();
        let data: (T & { error?: string }) | null = null;
        if (text) {
            try { data = JSON.parse(text) as T & { error?: string }; }
            catch {
                if (!response.ok) throw Error(response.status === 401 ? labelText('登录状态已过期，请刷新页面') : `暂时无法完成操作（HTTP ${response.status}）`);
                throw Error('响应数据格式无效，请重试');
            }
        }
        if (!response.ok) throw Error(data?.error || (response.status === 401 ? labelText('登录状态已过期，请刷新页面') : `暂时无法完成操作（HTTP ${response.status}）`));
        if (data === null) throw Error('响应数据为空，请重试');
        return data;
    };
    if (payload === undefined) return readJournal(path, signal, decode);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 20_000);
    try {
        return await decode(await fetch(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
        }));
    } catch (error) {
        if (controller.signal.aborted && !signal?.aborted) throw Error('请求超时，请稍后重试。');
        throw error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}
const blankPrice=():Price=>({model:'',effective:dayKey(),input:'',cached:'',output:'',source:labelText('自定义'),verified:dayKey()});

export const BillingPanel = memo(function BillingPanel({initialSettings=false,mode,onBackToSettings,scope,today,onFilters,onPricesChanged,projects,refreshRevision=0,actions,prefetchFetch,initialBilling,clientNavigation=false}:{
 initialSettings?:boolean;
 mode?:'report'|'settings';
 onBackToSettings?:()=>void;
 scope?:ReportFilters|null;
 today:string;
 onFilters?:(filters:ReportFilters)=>void;
 onPricesChanged:()=>void;
 projects:Project[];
 refreshRevision?:number;
 actions?:import('react').ReactNode;
 prefetchFetch?:PrefetchFetch;
 initialBilling?:Report|null;
 clientNavigation?:boolean;
}){
 const hydrated=useSyncExternalStore(emptySubscribe,()=>true,()=>false);
 const [ranking,setRanking]=useState<'models'|'projects'>('models');
 const [detail,setDetail]=useState<(typeof detailTabs)[number]['id']>('daily');
 const rankingTrackRef = useSlidingIndicator(ranking);
 const detailTrackRef = useSlidingIndicator(detail);
 const [source,setSource]=useState(scope?.source??'all');
 const [preset,setPreset]=useState<UsagePreset>((scope?.preset as UsagePreset)??'all'),[configError,setConfigError]=useState('');
 const [savedFrom,setFrom]=useState(scope?.from??''),[savedTo,setTo]=useState(scope?.to??''),[project,setProject]=useState(scope?.project??''),[model,setModel]=useState(scope?.model??'');
 const {from,to}=resolveUsageRange({preset,from:savedFrom,to:savedTo},today);
 const [pagination,setPagination]=useState({from:'',to:'',offset:0});
 const offset=pagination.from===from&&pagination.to===to?pagination.offset:0;
 const setOffset=useCallback((offset:number)=>setPagination({from,to,offset}),[from,to]);
 const [restoreCache]=useState(()=>canRestoreJournalTab(clientNavigation));
 const [fallback,setFallback]=useState(()=>restoreCache?readBillingOverview():undefined);
 const [result,setResult]=useState<{query:string;data:Report}|null>(()=>{
  const seed=initialBilling??(restoreCache?readUsageCache(billingCacheScope,defaultBillingQuery,validBillingReport):null);
  return seed?{query:defaultBillingQuery,data:seed}:null;
 });
 const initialKey=defaultBillingQuery+'#0#0';
 const onInitialQuery=useRef(true);
 const seedCached=useRef(false);
 const seedNeedsRefresh=useRef(initialBilling?.fxNeedsRefresh??false);
 const [settledKey,setSettledKey]=useState(()=>result?initialKey:'');
 const [fetchError,setFetchError]=useState<{key:string;message:string}|null>(null);
 const [actionError,setActionError]=useState('');
 const [config,setConfig]=useState<BillingConfig|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState(mode ?? (initialSettings?'settings':'report'));
 const [price,setPrice]=useState<Price>(blankPrice),[preview,setPreview]=useState<Preview|null>(null),[candidate,setCandidate]=useState<BillingConfig|null>(null),[refreshKey,setRefreshKey]=useState(0),[configAttempt,setConfigAttempt]=useState(0);
 const configRead=useRef<AbortController|null>(null);
 const mountedRef=useRef(true);
 useEffect(()=>{
  mountedRef.current=true;
  return()=>{mountedRef.current=false;configRead.current?.abort();};
 },[]);
 const changingPrices=useRef(false);
 const knownRevision=useRef<number|null>(result?.data.revision ?? null);
 const acceptConfig=useCallback((next:BillingConfig,changed=false)=>{
  const previous=knownRevision.current;
  if(previous!==null&&next.revision<previous){
   setConfigError('价格已更新，请重新读取设置。');
   return;
  }
  knownRevision.current=next.revision;
  setConfig(next);
  setConfigError('');
  if(changed||(previous!==null&&previous!==next.revision)){
   // Until the replacement arrives, never label last revision's amounts
   // as a successful recalculation or fall back to the old overview.
   setResult(null);
   setFallback(undefined);
   onPricesChanged();
   setRefreshKey(k=>k+1);
  }
 },[onPricesChanged]);

 const invalidRange=!!(from&&to&&from>to);
 const query=useMemo(()=>new URLSearchParams({source,from,to,project,model,offset:String(offset)}).toString(),[source,from,to,project,model,offset]);
 const requestKey=`${query}#${refreshKey}#${refreshRevision}`;

 const activeTab = mode ?? tab;
 useEffect(()=>{
  if(!hydrated || activeTab==='settings')return;
  if(requestKey!==initialKey)onInitialQuery.current=false;
  if(invalidRange)return;
  const hasSeed=!!initialBilling&&onInitialQuery.current;
  if(hasSeed){
   if(!seedCached.current){
    writeUsageCache(billingCacheScope,query,initialBilling);
    seedCached.current=true;
   }
   if(!seedNeedsRefresh.current)return;
  }
  let active=true;
  const controller=new AbortController();
  const fresh=refreshKey>0;
  const path='/api/billing?'+query;
  const promise=prefetchFetch&&!fresh&&!hasSeed
   ? prefetchFetch<Report>(path,controller.signal)
   : api<Report>(path,undefined,controller.signal);
  promise.then(d=>{
   if(!active)return;
   if(!validBillingReport(d))throw Error('费用数据格式无效');
   const previous=knownRevision.current;
   if(previous!==null&&d.revision<previous)throw Error('价格版本已变化，请重新读取费用。');
   if(previous!==null&&d.revision>previous){
    setFallback(undefined);
    onPricesChanged();
   }
   knownRevision.current=d.revision;
   if(hasSeed)seedNeedsRefresh.current=false;
   setResult({query,data:d});
   writeUsageCache(billingCacheScope,query,d);
   setFetchError(null);
   setSettledKey(requestKey);
  }).catch(e=>{
   if(!active||controller.signal.aborted)return;
   if(hasSeed)seedNeedsRefresh.current=false;
   setFetchError({key:requestKey,message:(e as Error).message});
   setSettledKey(requestKey);
  });
  return()=>{active=false;controller.abort();};
 },[hydrated,activeTab,invalidRange,query,requestKey,refreshKey,refreshRevision,prefetchFetch,initialBilling,initialKey,onPricesChanged]);

 useEffect(()=>{
  if(activeTab!=='settings'||changingPrices.current)return;
  const controller=new AbortController();
  configRead.current=controller;
  api<BillingConfig>('/api/billing/config',undefined,controller.signal)
   .then(next=>{if(!controller.signal.aborted)acceptConfig(next);})
   .catch(e=>{if(!controller.signal.aborted)setConfigError((e as Error).message);});
  return()=>{controller.abort();};
 },[refreshRevision,activeTab,configAttempt,acceptConfig]);

 const filter=useCallback((f:()=>void)=>{setOffset(0);setActionError('');f();},[setOffset]);
 const invalidate=useCallback(()=>{setPreview(null);setCandidate(null);setMessage('');},[]);
 function beginPriceChange(){
   changingPrices.current=true;
   configRead.current?.abort();
   setBusy(true);setConfigError('');setActionError('');
 }
 async function syncPrices(){
   if(changingPrices.current)return;
   beginPriceChange();invalidate();
   try{
     const synced=await api<{config:BillingConfig;matched:number;updated:number;publication:string}>('/api/billing/config',{action:'sync'});
     if(!mountedRef.current)return;
     acceptConfig(synced.config,synced.updated>0);
     setMessage(`已匹配 ${synced.matched} 个模型，更新 ${synced.updated} 个价格版本。`+(synced.publication==='retry'?'公开汇总等待重试。':''));
   }catch(e){if(mountedRef.current)setConfigError((e as Error).message);}
   finally{changingPrices.current=false;if(mountedRef.current)setBusy(false);}
 }
 async function review(){
   if(!config||busy||changingPrices.current)return;
   setBusy(true);setActionError('');setPreview(null);
   try{
     const next:BillingConfig={...config,prices:[...config.prices.filter(p=>!(p.model===price.model.trim()&&p.effective===price.effective)),{...price,model:price.model.trim(),source:labelText('自定义'),verified:dayKey()}]};
     const p=await api<Preview>('/api/billing/config',{action:'preview',config:next});
     if(!mountedRef.current)return;
     setCandidate(next);setPreview(p);
   }catch(e){
     if(!mountedRef.current)return;
     const message=(e as Error).message;
     setActionError(message);
     if(message.includes('新版本'))setConfigAttempt(n=>n+1);
   }
   finally{if(mountedRef.current)setBusy(false);}
 }
 async function save(){
   if(!preview||!candidate||candidate.revision!==config?.revision||changingPrices.current)return;
   beginPriceChange();
   try{
     const r=await api<{config:BillingConfig;publication:string}>('/api/billing/config',{action:'save',config:candidate,fingerprint:preview.fingerprint});
     if(!mountedRef.current)return;
     acceptConfig(r.config,true);invalidate();
     setMessage(r.publication==='retry'?'设置已保存，公开汇总等待重试。':'设置已保存，费用已重新计算。');
   }catch(e){
     if(!mountedRef.current)return;
     setActionError((e as Error).message);setPreview(null);setCandidate(null);
     const controller=new AbortController();
     configRead.current=controller;
     const current=await api<BillingConfig>('/api/billing/config',undefined,controller.signal).catch(()=>null);
     if(mountedRef.current&&!controller.signal.aborted&&current)acceptConfig(current);
   }finally{changingPrices.current=false;if(mountedRef.current)setBusy(false);}
 }
 useEffect(()=>{onFilters?.({source,from,to,project,model,preset});},[onFilters,source,from,to,project,model,preset]);

 const loading=!invalidRange&&settledKey!==requestKey;
 const hasResultForQuery = result?.query === query;
 const cachedForQuery=useMemo(
  ()=>!invalidRange&&!hasResultForQuery&&(restoreCache||query!==defaultBillingQuery)?readUsageCache(billingCacheScope,query,validBillingReport):null,
  [invalidRange,hasResultForQuery,restoreCache,query],
 );
 const data=invalidRange
  ? null
  : result?.query===query
   ? result.data
   : cachedForQuery ?? (loading ? result?.data ?? null : null);
 const isStale=loading&&!!data&&result?.query!==query&&!cachedForQuery;
 const error=invalidRange?labelText('开始日期不能晚于结束日期'):actionError||(fetchError?.key===requestKey?fetchError.message:'');
 const shown=isStale&&result?new URLSearchParams(result.query):null;
 const modelCosts=useMemo(()=>data?.models??[],[data?.models]);
 const rankingRows=useMemo(()=>ranking==='models'?modelCosts:data?.projects??[],[ranking,modelCosts,data?.projects]);
 const maxRankVal=useMemo(()=>rankingRows.reduce((m,row)=>{
  const v=pricedCount(row.total)?Number(BigInt(amountOf(row.total))):0;
  return v>m?v:m;
 },0),[rankingRows]);
 const defaultOverview=query===defaultBillingQuery?fallback:undefined;
 const total=data?.summary??defaultOverview?.fee;
 const activeBillDays=useMemo(()=>data?.trend?.filter(d=>pricedCount(d)>0||d.pricedTokens>0).length??0,[data?.trend]);
 const avgCnyPico=useMemo(()=>{
  if(!total||!pricedCount(total)||!activeBillDays)return null;
  return String(BigInt(amountOf(total))/BigInt(activeBillDays));
 },[total,activeBillDays]);
 const shownFrom=shown?.get('from')??from,shownTo=shown?.get('to')??to;
 const covered=data?data.coverage.some(r=>(!shownTo||r.start<=shownTo)&&(!shownFrom||r.end>=shownFrom)):!!defaultOverview?.hasRecords;
 const availableModels=useMemo(()=>data?.availableModels??result?.data.availableModels??[],[data,result]);
 const trend=data?.trend;
 const dailyRows=useMemo(()=>trend?trend.slice().reverse():[],[trend]);
 const availablePriceModels=data?.availablePriceModels;
 const modelSuggestions=useMemo(()=>[...new Set([...(availablePriceModels??[]),...(config?.prices.map(p=>p.model)||[])])],[availablePriceModels,config]);
 const totalCnyBig = useMemo(() => total && pricedCount(total) ? BigInt(amountOf(total)) : BigInt(0), [total]);
 const maxDayCny = useMemo(() => {
  let peak = 0;
  for (const row of dailyRows) {
   const v = pricedCount(row) ? Number(BigInt(amountOf(row))) : 0;
   if (v > peak) peak = v;
  }
  return peak;
 }, [dailyRows]);
 const pricedRatioChip = useMemo(() => {
  if (!total) return undefined;
  const all = total.pricedTokens + total.unpricedTokens;
  if (!all) return undefined;
  return ((total.pricedTokens / all) * 100).toFixed(0) + '%';
 }, [total]);
 const handleRangeChange=useCallback((range:{preset:UsagePreset;from:string;to:string})=>{
  filter(()=>{setPreset(range.preset);setFrom(range.from);setTo(range.to);});
 },[filter]);
 const handleBackFromSettings=useCallback(()=>{
  if(onBackToSettings)onBackToSettings();
  else {setTab('report');setActionError('');}
 },[onBackToSettings]);
 const headingActions=useMemo(()=>(
  <>
   {activeTab==='settings'&&<JournalButton className="button settings-back-btn" onClick={handleBackFromSettings}><ArrowLeft size={14}/>{onBackToSettings?labelText('返回设置'):labelText('返回费用')}</JournalButton>}
   {actions}
  </>
 ),[activeTab,handleBackFromSettings,onBackToSettings,actions]);

 return <section className={`usage-workspace billing-workspace ${activeTab==='settings'?'settings-price-view':''}`} aria-label={activeTab==='settings'?labelText('价格与汇率'):labelText('费用明细')}><JournalPageHeading title={activeTab==='settings'?labelText('价格与汇率'):labelText('用量与费用')} actions={headingActions}/>
 {error&&<div className="error-banner" role="alert">{error}<JournalButton onClick={()=>setRefreshKey(k=>k+1)}>{labelText('重试报告')}</JournalButton></div>}{configError&&<div className="error-banner" role="alert">价格配置：{configError}<JournalButton onClick={()=>setConfigAttempt(n=>n+1)}>{labelText('重试配置')}</JournalButton></div>}{message&&<p role="status">{message}</p>}
 {activeTab==='report'?<>
 <UsageRangeControls preset={preset} from={from} to={to} today={today} onChange={handleRangeChange}>
   <JournalSelect aria-label={labelText('费用来源')} value={source} onChange={e => filter(()=>setSource(e.target.value))}>{usageSources.map(value => <option key={value} value={value}>{usageSourceLabel(value)}</option>)}</JournalSelect><JournalSelect aria-label={labelText('费用项目')} value={project} onChange={e=>filter(()=>setProject(e.target.value))}><option value="">{labelText('所有项目')}</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</JournalSelect><JournalSelect aria-label={labelText('费用模型')} value={model} onChange={e=>filter(()=>setModel(e.target.value))}><option value="">{labelText('所有模型')}</option>{availableModels.map(m=><option key={m}>{m}</option>)}</JournalSelect>
 </UsageRangeControls>
 {isStale&&result&&<span role="status" className="report-updating">正在更新，当前显示 {previousScope(result.query,projects)}</span>}
 <div className="usage-dashboard billing-report" aria-busy={loading} style={isStale?{opacity:0.72,transition:'opacity 150ms ease'}:undefined}>
   <div className="usage-kpis">
     <OverviewMetric label={labelText('预估费用')} icon={<Coins size={16}/>} value={!total?'—':pricedCount(total)||covered&&!total.pricedTokens&&!total.unpricedTokens?moneyUnit+feeMoney(amountOf(total)):'—'} unit=""/>
     <OverviewMetric label={labelText('活跃日均费用')} icon={<Banknote size={16}/>} value={avgCnyPico?moneyUnit+feeMoney(avgCnyPico):covered&&total&&!total.pricedTokens&&!total.unpricedTokens?moneyUnit+'0.00':'—'} unit={avgCnyPico?labelText('/ 天'):''}/>
     <OverviewMetric label={labelText('已计价用量')} icon={<CheckCheck size={16}/>} value={!total?'—':covered||total.pricedTokens||total.unpricedTokens?formatTokens(total.pricedTokens):'—'} title={total?fmt(total.pricedTokens):undefined} unit="Token" chipLabel={labelText('覆盖')} chip={pricedRatioChip}/>
   </div>
   <div className="usage-analysis-row billing-analysis" data-single={!!from && from===to}>
     {(!from || from!==to) && <FeeTrend points={data?.trend??[]} pending={!data && loading}/>}
     <Card className="usage-composition-panel billing-ranking">
       <div className="usage-panel-heading"><h2>{labelText('费用排行')}</h2><div ref={rankingTrackRef} className="usage-presets sliding-track" role="group" aria-label={labelText('费用排行维度')}>
         {(['models','projects'] as const).map(key=><button type="button" key={key} aria-pressed={ranking===key} onClick={()=>setRanking(key)}>{key==='models'?labelText('按模型'):labelText('按项目')}</button>)}
       </div></div>
       <div className="fee-scroll panel-reveal" key={ranking} tabIndex={0} role="region" aria-label={labelText('费用排行')}>
         {!data && loading ? <div className="chart-loading" aria-label={labelText('费用排行')} aria-busy="true"/> : <>
           {rankingRows.map((r, idx) => {
             const val = pricedCount(r.total) ? Number(BigInt(amountOf(r.total))) : 0;
             const pct = maxRankVal > 0 ? Math.max(val > 0 ? 3 : 0, (val / maxRankVal) * 100) : 0;
             return <div className="fee-rank-row" key={r.name}>
               <div className="fee-rank-head">
                 <span className="fee-rank-index">{String(idx + 1).padStart(2, '0')}</span>
                 <span className="fee-rank-name" title={r.name}>{r.name}</span>
                 <strong className="mono">{pricedCount(r.total)?moneyUnit+feeMoney(amountOf(r.total)):'—'}</strong>
               </div>
               <span className="fee-rank-track" aria-hidden="true"><i style={{width: pct.toFixed(1) + '%'}}/></span>
             </div>;
           })}
           {data&&!rankingRows.length&&<p className="empty-state">{labelText('此范围尚无记录')}</p>}
         </>}
       </div>
     </Card>
   </div>
   <Card className="usage-detail-panel fee-tasks">
     <div className="usage-detail-heading">
       <div ref={detailTrackRef} className="usage-detail-tabs sliding-track" role="group" aria-label={labelText('费用明细视图')}>
         {detailTabs.map(({id,label})=><button key={id} type="button" aria-pressed={detail===id} onClick={()=>setDetail(id)}>{label}</button>)}
       </div>
       {data?.first&&data.last&&<span>{data.first} — {data.last}</span>}
     </div>
     {detail==='daily'&&<div className="fee-scroll panel-reveal" key="daily" tabIndex={0} role="region" aria-label={labelText('每日费用记录')}>
       <Table className="usage-daily-table billing-daily-table">
         <TableHeader><TableRow>{[labelText('日期'),labelText('已计价 Token'),labelText('占总费用'),labelText('预估费用')].map(h=><TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
         <TableBody>{dailyRows.map(day=>{
           const dayVal = pricedCount(day) ? Number(BigInt(amountOf(day))) : 0;
           const dayShare = totalCnyBig > BigInt(0) && pricedCount(day) ? (dayVal / Number(totalCnyBig)) * 100 : 0;
           const barPct = maxDayCny > 0 && dayVal > 0 ? Math.max(4, (dayVal / maxDayCny) * 100) : 0;
           return <TableRow key={day.day}>
             <TableCell>{day.day}</TableCell>
             <TableCell className="mono">{exactCountFmt.format(day.pricedTokens)}</TableCell>
             <TableCell><div className="billing-day-share"><span className="billing-day-track" aria-hidden="true"><i style={{width: `${Math.min(100, barPct).toFixed(1)}%`}}/></span><strong className="mono">{pricedCount(day) && totalCnyBig > BigInt(0) ? (dayShare < 0.1 ? '<0.1%' : dayShare.toFixed(1) + '%') : '—'}</strong></div></TableCell>
             <FeeCells total={day}/>
           </TableRow>;
         })}</TableBody>
       </Table>
       {data&&!data.trend.length&&<p className="empty-state">{labelText('此范围尚无每日记录')}</p>}
     </div>}
     {detail==='ranking'&&<div className="fee-scroll panel-reveal" key="ranking" tabIndex={0} role="region" aria-label={labelText('项目与模型费用')}>
       <div className="usage-ranking-grid">
         {(['projects','models'] as const).map(key=>{
           const label=key==='projects'?labelText('项目'):labelText('模型');
           const rows=key==='models'?modelCosts:data?.projects??[];
           return <section key={key} className="usage-ranking" aria-label={`${label}费用`}>
             <Table className="usage-daily-table">
               <TableHeader><TableRow>{[label,labelText('预估费用')].map(h=><TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
               <TableBody>{rows.map((row,index)=><TableRow key={index}><TableCell title={row.name}>{row.name}</TableCell><FeeCells total={row.total}/></TableRow>)}</TableBody>
             </Table>
             {data&&!rows.length&&<p className="empty-state">此范围尚无{label}费用</p>}
           </section>;
         })}
       </div>
     </div>}
     {detail==='activity'&&<>
       <div className="fee-scroll panel-reveal" key="activity" tabIndex={0} role="region" aria-label={labelText('活动费用明细')}>
         <Table className="usage-daily-table fee-activity-table">
           <TableHeader><TableRow>{[labelText('活动'),labelText('来源'),labelText('项目 / 模型'),labelText('日期'),labelText('预估费用')].map(h=><TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
           <TableBody>{data?.tasks.map(task=><TableRow key={task.id}>
             <TableCell title={task.title}>{task.title}</TableCell><TableCell>{usageSourceLabel(task.source)}</TableCell><TableCell title={task.project||'未分类'}>{task.project||'未分类'}<small className="fee-model" title={task.model||undefined}>{task.model||'模型信息已清除'}</small></TableCell><TableCell>{task.day}</TableCell><FeeCells total={task.cost}/>
           </TableRow>)}</TableBody>
         </Table>
         {data&&!data.tasks.length&&<p className="empty-state">{labelText('此范围尚无活动记录')}</p>}
       </div>
       <div className="pagination"><JournalButton className="button" disabled={!offset||loading} onClick={()=>setOffset(Math.max(0,offset-30))}>{labelText('上一页')}</JournalButton><span>第 {Number(shown?.get('offset')??offset)/30+1} 页 · {data?.taskCount??'—'} 条</span><JournalButton className="button" disabled={data?.nextOffset==null||loading} onClick={()=>{if(data?.nextOffset!=null)setOffset(data.nextOffset);}}>{labelText('下一页')}</JournalButton></div>
     </>}
   </Card>

 </div></>:<>
 <Card className="panel fee-settings"><h2>{labelText('模型价格')}</h2><p className="muted-copy">单价单位为 USD / 百万 Token，最多六位小数。按 {timeZone} 日期生效；修改同一模型和生效日会更新该版本，改用其他生效日将新增版本并保留原版本。早于最早价格生效日且有模型信息的记录，按当前已生效单价回算。人民币自动使用最新汇率，无需手动设置。</p><fieldset disabled={busy} className="fee-form"><><label>{labelText('模型')}<Input aria-label={labelText('计价模型')} placeholder="如 gpt-5.3-codex" list="billing-models" value={price.model} onChange={e=>{setPrice({...price,model:e.target.value});invalidate();}}/><datalist id="billing-models">{modelSuggestions.map(m=><option value={m} key={m}/>)}</datalist></label><label>{labelText('生效日期')}<Input aria-label={labelText('价格生效日期')} type="date" value={price.effective} onChange={e=>{setPrice({...price,effective:e.target.value});invalidate();}}/></label>{(['input','cached','output'] as const).map((k,i)=><label key={k}>{[labelText('输入单价'),labelText('缓存输入单价'),labelText('输出单价')][i]}<Input aria-label={[labelText('输入单价'),labelText('缓存输入单价'),labelText('输出单价')][i]} placeholder="0.00" inputMode="decimal" value={price[k]} onChange={e=>{setPrice({...price,[k]:e.target.value});invalidate();}}/></label>)}</><JournalButton className="button" disabled={!config||busy} onClick={review}>{labelText('预览变更')}</JournalButton></fieldset>
 {preview&&candidate?.revision!==config?.revision&&<p role="status">价格版本已更新，已保留你的输入。请重新预览变更。</p>}
 {preview&&candidate?.revision===config?.revision&&<div className="fee-preview" role="status"><h3>{labelText('变更影响 · 全部已同步记录')}</h3><p>{moneyUnit}{feeMoney(amountOf(preview.before))} → {moneyUnit}{feeMoney(amountOf(preview.after))}</p><p>影响 {fmt(preview.affectedTokens)} Token。保存后公开汇总同步更新。</p><JournalButton className="button primary" disabled={busy} onClick={save}>{labelText('确认保存此版本')}</JournalButton><JournalButton className="button" disabled={busy} onClick={invalidate}>{labelText('取消')}</JournalButton></div>}</Card>
 <Card className="panel fee-settings"><div className="usage-panel-heading"><h2>价格版本 <small>当前设置 v{config?.revision??'—'}</small></h2><JournalButton className="button" disabled={busy} onClick={syncPrices}>从 models.dev 同步</JournalButton></div><p className="muted-copy">各客户端同步时会从 models.dev 检查价格，首次发现新模型时立即查询。新版本从同步当日生效，自定义价格优先。</p><div className="fee-scroll" tabIndex={0} role="region" aria-label="费用记录滚动区"><Table className="fee-prices-table"><TableHeader><TableRow>{[labelText('模型'),labelText('生效日期'),labelText('输入 / 缓存 / 输出'),labelText('来源'),labelText('操作')].map((h,i)=><TableHead key={i}>{h}</TableHead>)}</TableRow></TableHeader><TableBody>{!config && !configError ? <TableRow><TableCell colSpan={5} className="usage-table-empty">正在读取价格版本…</TableCell></TableRow> : config?.prices.length ? config.prices.map(p=><TableRow key={p.model+p.effective}><TableCell>{p.model}</TableCell><TableCell>{p.effective}</TableCell><TableCell className="mono">{p.input} / {p.cached||labelText('未提供')} / {p.output}</TableCell><TableCell>{p.source.startsWith('https://developers.openai.com/')?<a href={p.source} target="_blank" rel="noreferrer">{labelText('官方参考价')}</a>:p.source==='https://models.dev/api.json'?<a href={p.source} target="_blank" rel="noreferrer">models.dev</a>:p.source}<small className="fee-model">核验 {p.verified}</small></TableCell><TableCell className="fee-price-action"><JournalButton className="button" disabled={busy} onClick={()=>{setPrice({...p});invalidate();}}>{labelText('编辑')}</JournalButton></TableCell></TableRow>) : !configError && <TableRow><TableCell colSpan={5} className="usage-table-empty">{labelText('暂无价格版本')}</TableCell></TableRow>}</TableBody></Table></div></Card>
 <Card className="panel fee-settings"><h2>{labelText('估算口径与汇率')}</h2><p className="muted-copy">按参考单价估算，非实际账单。未包含订阅、税费、工具调用及服务档位或长上下文附加费。缓存属于输入，推理属于输出。</p><FxNotice fx={data?.liveFx||config?.liveFx||fallback?.liveFx}/>{useCny&&<p className="muted-copy">每5分钟检查最新报价；休市使用最近参考价，连接失败时标记缓存报价。美元费用仍按模型单价生效日期计算。</p>}</Card></>}
 </section>;
});
