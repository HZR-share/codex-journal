/** Public FX data only. This module is shared by both Sites. */
export type LiveFx={rate:string|null;asOf:string|null;checkedAt:string;kind:'live'|'ecb_daily'|'market_daily'|'unavailable';marketSession:string;stale:boolean;delaySeconds:number;provider?:'exchangerate.dev'|'exchangerate-api.com';fallbackFetchedAt?:string};
// Backoff travels with the stored quote across isolates, never with the report.
type StoredFx=LiveFx & {primaryRetryAt?:number;primaryBackoffMs?:number};
export type FxCache={load:()=>Promise<StoredFx|null>;save:(value:StoredFx)=>Promise<void>};
const FIVE_MINUTES=300000,HOUR=3600000;

function quote(value:StoredFx):LiveFx{
 if(value.primaryRetryAt===undefined&&value.primaryBackoffMs===undefined)return value;
 const copy={...value};
 delete copy.primaryRetryAt;
 delete copy.primaryBackoffMs;
 return copy;
}

function onRateLimit(previous:StoredFx|null,retryAfter:string|null,now:number){
 const primaryBackoffMs=Math.min(HOUR,Math.max(FIVE_MINUTES,2*(previous?.primaryBackoffMs??0)));
 const delay=retryAfter&&/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter??'')-now;
 const wait=Number.isFinite(delay)?Math.max(primaryBackoffMs,Math.min(delay,24*HOUR)):primaryBackoffMs;
 return {primaryRetryAt:now+wait,primaryBackoffMs};
}

function reusableBackup(value:StoredFx|null,now:number){
 if(!value?.rate||value.provider!=='exchangerate-api.com')return false;
 const age=now-Date.parse(value.fallbackFetchedAt||value.checkedAt);
 return age>=0&&age<HOUR;
}

function canReuse(value:StoredFx,now:number){
 return isFxFresh(value,now)||(!value.stale&&(value.primaryRetryAt??0)>now&&reusableBackup(value,now));
}
export function isFxFresh(fx:LiveFx|null,now=Date.now()){
 const age=fx?now-Date.parse(fx.checkedAt):Infinity;
 return age>=0&&age<(fx?.stale?60000:FIVE_MINUTES);
}
export const FX_MAX_STALE_MS = 7 * 86400000;

function markAgedQuote(value: StoredFx, now = Date.now()): StoredFx {
 return !value.stale && value.asOf && now - Date.parse(value.asOf) > FX_MAX_STALE_MS
  ? {...value,stale:true}
  : value;
}

// An SSR batch may already contain the durable quote. Apply the same aging
// and metadata filtering as a regular cached read without initiating I/O.
export function cachedFxQuote(value: StoredFx): LiveFx {
 return quote(markAgedQuote(value));
}

export type DeferFx=(work:Promise<unknown>)=>void;
export function memoryFxCache(loadStored:FxCache['load'],saveStored:FxCache['save']){
 let cached:StoredFx|null=null;
 let loading:Promise<StoredFx|null>|null=null;
 let pending:Promise<LiveFx>|null=null;
 async function load(){
  // Share cold storage reads across SSR and API callers. A miss remains retryable.
  const value=cached??await (loading??=loadStored().catch(()=>null).then(stored=>{
   // A network refresh can finish while D1 is reading its earlier snapshot.
   if(stored?.rate&&(!cached?.rate||stored.checkedAt>cached.checkedAt))cached=stored;
   return cached??stored;
  }).finally(()=>{loading=null;}));
  return value ? markAgedQuote(value) : null;
 }
 function refresh(previous:StoredFx|null,recheckStored:boolean){
  return pending??=(async()=>{
   // Another isolate may already have refreshed while this one's copy was aging.
   const stored=recheckStored?await loadStored().catch(()=>null):null;
   const latest=stored?.rate&&(!previous?.rate||stored.checkedAt>previous.checkedAt)?markAgedQuote(stored):previous;
   cached=latest;
   return latestFx({
    load:async()=>latest,
    save:async value=>{
     cached=value;
     if(value.rate)await saveStored(value).catch(error=>console.warn('Unable to persist FX:',error));
    },
   });
  })().finally(()=>{pending=null;});
 }
 return {
  async load(){const value=await load();return value?quote(value):null;},
  async read(defer?:DeferFx){
   const value=await load();
   if(value&&canReuse(value,Date.now()))return quote(value);
   // A prior failed quote is cached for the backoff window. A peer
   // may have persisted a fresh rate since that miss. A true cold read
   // has already consulted storage above.
   if(!value?.rate)return refresh(value,value!==null);
   if(!pending){
    const work=refresh(value,true);
    if(defer){
     try{defer(work);return quote(value);}catch{ /* A request context may be unavailable. */ }
    }
    void work;
   }
   return quote(value);
  },
 };
}
const endpoint='https://api.exchangerate.dev/v1/latest/USD?symbols=CNY';
export async function latestFx(cache:FxCache,now=Date.now()):Promise<LiveFx>{
 const previous=await cache.load();
 const cached=previous?markAgedQuote(previous,now):null;
 if(cached&&canReuse(cached,now))return quote(cached);
 let result:StoredFx|undefined;
 const cooling=(cached?.primaryRetryAt??0)>now;
 let retry=cooling?{primaryRetryAt:cached?.primaryRetryAt,primaryBackoffMs:cached?.primaryBackoffMs}:undefined;
 if(!cooling)try{
  const r=await fetch(endpoint,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(4000),redirect:'manual'});
  if(r.status===429)retry=onRateLimit(cached,r.headers.get('Retry-After'),now);
  if(!r.ok)throw Error('FX HTTP '+r.status);
  const b=await r.json() as {result?:string;base?:string;rates?:{CNY?:number};effective_at?:{CNY?:string};data_updated_at?:string;source?:string;sources?:{CNY?:string};market_session?:string;stale?:{CNY?:boolean}};
  const rate=b.rates?.CNY,asOf=b.effective_at?.CNY||b.data_updated_at||'',kind=b.sources?.CNY||b.source;
  if(b.result!=='success'||b.base!=='USD'||typeof rate!=='number'||!Number.isFinite(rate)||rate<0.000001||rate>1000||!Number.isFinite(Date.parse(asOf))||Date.parse(asOf)>now+300000||!['live','ecb_daily','market_daily'].includes(kind||''))throw Error('Invalid FX');
  result={rate:rate.toFixed(6),asOf:new Date(asOf).toISOString(),checkedAt:new Date(now).toISOString(),kind:kind as LiveFx['kind'],marketSession:['open','weekend','interbank_closed'].includes(b.market_session||'')?b.market_session!:'interbank_closed',stale:b.stale?.CNY===true||now-Date.parse(asOf)>FX_MAX_STALE_MS,delaySeconds:kind==='live'?900:0,provider:'exchangerate.dev'};
 }catch(e){
  console.warn('FX primary unavailable:',e instanceof Error?e.message:'invalid response');
 }
 if(!result){
  const fallback=cooling?cached:await cache.load()||cached;
  // A faster isolate may already have recovered while this fetch was pending.
  if(fallback&&fallback.checkedAt>new Date(now).toISOString())return quote(markAgedQuote(fallback,now));
  try{
   if(fallback&&reusableBackup(fallback,now)){
    result=markAgedQuote({...quote(fallback),checkedAt:new Date(now).toISOString(),
     fallbackFetchedAt:fallback.fallbackFetchedAt||fallback.checkedAt},now);
   }
   else{
    const r=await fetch('https://open.er-api.com/v6/latest/USD',{headers:{Accept:'application/json'},signal:AbortSignal.timeout(4000),redirect:'manual'});if(!r.ok)throw Error('FX backup HTTP '+r.status);
    const b=await r.json() as {result?:string;base_code?:string;rates?:{CNY?:number};time_last_update_unix?:number};const rate=b.rates?.CNY,asOf=Number(b.time_last_update_unix)*1000;
    if(b.result!=='success'||b.base_code!=='USD'||typeof rate!=='number'||!Number.isFinite(rate)||rate<0.000001||rate>1000||!Number.isFinite(asOf)||asOf<=0||asOf>now+300000)throw Error('Invalid backup FX');
    result={rate:rate.toFixed(6),asOf:new Date(asOf).toISOString(),checkedAt:new Date(now).toISOString(),kind:'market_daily',marketSession:'interbank_closed',stale:now-asOf>FX_MAX_STALE_MS,delaySeconds:0,provider:'exchangerate-api.com',fallbackFetchedAt:new Date(now).toISOString()};
   }
  }catch{result={rate:fallback?.rate||null,asOf:fallback?.asOf||null,checkedAt:new Date(now).toISOString(),kind:fallback?.kind||'unavailable',marketSession:fallback?.marketSession||'interbank_closed',stale:true,delaySeconds:fallback?.delaySeconds||0,provider:fallback?.provider,fallbackFetchedAt:fallback?.fallbackFetchedAt};}
  if(retry)result={...result,...retry};
 }
 await cache.save(result);return quote(result);
}
export function currentCny(usdPico:string,fx:LiveFx){if(!fx.rate)return '0';const [whole,fraction='']=fx.rate.split('.');const micro=BigInt(whole)*BigInt(1000000)+BigInt(fraction.padEnd(6,'0'));return String(BigInt(usdPico)*micro/BigInt(1000000));}
