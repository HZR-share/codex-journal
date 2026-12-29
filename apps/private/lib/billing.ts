import {validModelName,type ModelUsage} from './public-model';
import {reportModelName} from './report-model';
import {db,validDay,setting,readBatch,type ReadStatements} from './store';
import * as workers from 'cloudflare:workers';
import {cachedFxQuote,memoryFxCache,isFxFresh,currentCny,type LiveFx,type DeferFx} from './live-fx';
import {dayKey} from './journal';
import {catalogUrl} from './model-prices';
import {decimalMicro,priceEvent,addTotal,emptyTotal,type BillingConfig,type Price,type Fx,type BillingTotal,type BillingEvent} from './billing-core';
export {priceEvent,addTotal,emptyTotal};
function parseStoredFx(raw:string|undefined):LiveFx|null{
 if(!raw)return null;
 try{return JSON.parse(raw) as LiveFx;}catch{return null;}
}
const fxStore={
 load:async()=>{try{return (await setting('billing_live_fx')) as LiveFx|null;}catch{return null;}},
 save:async(value:LiveFx)=>{
  if(!value.rate)return;
  await db().prepare(`INSERT INTO settings(key,value) VALUES('billing_live_fx',?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value
   WHERE NOT json_valid(settings.value) OR COALESCE(json_extract(settings.value,'$.checkedAt'),'')<=?`)
   .bind(JSON.stringify(value),value.checkedAt).run();
 },
};
const readFx=memoryFxCache(fxStore.load,fxStore.save);
const deferFx=Reflect.get(workers,'waitUntil') as DeferFx|undefined;
const UNAVAILABLE_FX:LiveFx={rate:null,asOf:null,checkedAt:'',kind:'unavailable',marketSession:'interbank_closed',stale:true,delaySeconds:0};

async function pricesAndRows<Rows extends unknown[]>(queries:ReadStatements<Rows>,initialize=false){
 const [heads,prices,fx,...rows]=await readBatch<[...ConfigRows,...Rows]>([...configQueries(),...queries]);
 const base=await resolveConfig(initialize,heads,prices,fx);
 return {base,rows:rows as {[I in keyof Rows]:Rows[I][]}};
}

// The public service converts USD with its own FX cache on every view. A
// changing private quote must not invalidate or delay the published snapshot.
export async function calendarBillingSnapshot<Rows extends unknown[]>(queries:ReadStatements<Rows>){
 const {base,rows}=await pricesAndRows(queries,true);
 return {config:{...base,liveFx:UNAVAILABLE_FX,priceAsOfDay:dayKey()},rows};
}
export const readBillingFx=()=>readFx.read(deferFx);
export async function billingSnapshot<Rows extends unknown[]>(queries:ReadStatements<Rows>,fx:Promise<LiveFx>|LiveFx=readBillingFx(),priceAsOfDay=dayKey()){
 const [{base,rows},liveFx]=await Promise.all([pricesAndRows(queries),fx]);
 return {config:{...base,liveFx,priceAsOfDay},rows,fxStale:false};
}
export async function billingContext():Promise<BillingConfig>{
 return (await billingSnapshot<[]>([])).config;
}

// Strictly read-only. Fetch the persisted rate alongside prices and totals
// in one snapshot so no external request (or second D1 turn) delays SSR.
export async function billingContextForSsr<Rows extends unknown[]=[]>(queries:ReadStatements<Rows>=[] as ReadStatements<Rows>,priceAsOfDay=dayKey()){
 const {base,rows:[quotes,...rows]}=await pricesAndRows<[{value:string},...Rows]>([
  db().prepare("SELECT value FROM settings WHERE key='billing_live_fx'"),...queries
 ]);
 const stored=parseStoredFx(quotes[0]?.value);
 const liveFx=stored?.rate?cachedFxQuote(stored):UNAVAILABLE_FX;
 return {config:{...base,liveFx,priceAsOfDay},rows:rows as {[I in keyof Rows]:Rows[I][]},fxStale:!liveFx.rate||!isFxFresh(liveFx)};
}
const source='https://developers.openai.com/api/docs/pricing';
// Standard short-context reference, verified 2026-10-31. Earlier identifiable records use current reference prices explicitly.
export function initialPrices(effective:string):Price[]{return [
 ['gpt-6-astra','10','1','50'],['gpt-6.1-sol','2','0.1','10'],['gpt-6.1-terra','1','0.05','5'],['gpt-6-luna','0.1','0.01','0.5'],['gpt-5.3-codex','1.75','0.175','14']
].map(([model,input,cached,output])=>({model,input,cached,output,effective,source,verified:'2026-10-31'}));}
type ConfigRows=[{revision:number|null},Price,Fx];
function configQueries():ReadStatements<ConfigRows>{
 return [
  db().prepare('SELECT max(revision) revision FROM billing_revisions'),
  db().prepare('SELECT model,effective,input,cached,output,source,verified FROM billing_prices WHERE revision=(SELECT max(revision) FROM billing_revisions) ORDER BY model,effective'),
  db().prepare('SELECT effective,rate FROM billing_fx WHERE revision=(SELECT max(revision) FROM billing_revisions) ORDER BY effective')
 ];
}
export async function billingConfig(initialize=true):Promise<BillingConfig>{
 return resolveConfig(initialize,...await readBatch<ConfigRows>(configQueries()));
}
async function resolveConfig(initialize:boolean,heads:ConfigRows[0][],prices:Price[],fx:Fx[]):Promise<BillingConfig>{
 const revision=heads[0]?.revision??null;
 if(revision!==null)return {revision,prices,fx};
 const defaults=initialPrices(dayKey());
 if(!initialize)return {revision:0,prices:defaults,fx:[]};
 await db().batch([
  db().prepare("INSERT OR IGNORE INTO billing_revisions(revision,created_at) VALUES(0,?)").bind(new Date().toISOString()),
  ...defaults.map(p=>db().prepare('INSERT INTO billing_prices(revision,model,effective,input,cached,output,source,verified) SELECT 0,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM billing_prices WHERE revision=0 AND model=?)').bind(p.model,p.effective,p.input,p.cached,p.output,p.source,p.verified,p.model))
 ]);
 return billingConfig(false);
}
export function validateConfig(c:BillingConfig){
 if(!c||typeof c!=='object'||Array.isArray(c)||!Number.isSafeInteger(c.revision)||c.revision<0||!Array.isArray(c.prices)||c.prices.length>2000||!Array.isArray(c.fx)||c.fx.length>2000)throw Error('价格设置无效');
 const seen=new Set<string>();for(const p of c.prices){if(!p||typeof p!=='object'||typeof p.model!=='string'||!p.model.trim()||p.model.length>100||!validDay(p.effective)||typeof p.source!=='string'||p.source.length>300||!validDay(p.verified))throw Error('模型价格字段无效');for(const k of ['input','cached','output'] as const){if(typeof p[k]!=='string')throw Error('价格格式无效');if(k!=='cached'||p.source!==catalogUrl||p[k]!=='')decimalMicro(p[k]);}const key=p.model+'|'+p.effective;if(seen.has(key))throw Error('模型生效日期重复');seen.add(key);}
 seen.clear();for(const f of c.fx){if(!f||typeof f!=='object'||!validDay(f.effective)||typeof f.rate!=='string'||decimalMicro(f.rate)<=BigInt(0))throw Error('汇率或日期无效');if(seen.has(f.effective))throw Error('汇率生效日期重复');seen.add(f.effective);}
}
export async function saveBillingConfig(c:BillingConfig){
 validateConfig(c);const old=await billingConfig();if(old.revision!==c.revision)throw Error('价格已有新版本，请刷新后再试');
 const revision=c.revision+1;
 const statements=[
  db().prepare('INSERT INTO billing_revisions(revision,created_at) VALUES(?,?)').bind(revision,new Date().toISOString()),
 ];
 if(c.prices.length)statements.push(db().prepare(
  'INSERT INTO billing_prices(revision,model,effective,input,cached,output,source,verified) SELECT ?,value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6 FROM json_each(?)'
 ).bind(revision,JSON.stringify(c.prices.map(p=>[p.model,p.effective,p.input,p.cached,p.output,p.source,p.verified]))));
 if(c.fx.length)statements.push(db().prepare(
  'INSERT INTO billing_fx(revision,effective,rate) SELECT ?,value->>0,value->>1 FROM json_each(?)'
 ).bind(revision,JSON.stringify(c.fx.map(f=>[f.effective,f.rate]))));
 try{await db().batch(statements);}catch(e){const current=await billingConfig();if(current.revision!==c.revision)throw Error('价格已有新版本，请刷新后再试');throw e;}
 return {...c,revision};
}
const PUBLIC_BUCKET_BITS=16;
const MAX_PUBLIC_GROUPED_TOKENS=Math.floor(Number.MAX_SAFE_INTEGER / 2**PUBLIC_BUCKET_BITS);
export async function publicBillingDays():Promise<Map<string,BillingTotal>>{
 const [config,rows]=await Promise.all([
  billingContext(),
  db().prepare(`SELECT day,model,cached_known,sum(input) input,sum(cached) cached,sum(output) output,sum(total) total
   FROM events GROUP BY day,model,cached_known,cached>0,rowid >> ${PUBLIC_BUCKET_BITS},CASE WHEN total>${MAX_PUBLIC_GROUPED_TOKENS} THEN rowid END
   ORDER BY day`).all<BillingEvent>()
 ]);
 const days=new Map<string,BillingTotal>();for(const e of rows.results)days.set(e.day,addTotal(days.get(e.day)||emptyTotal(),priceEvent(e,config)));for(const total of days.values())total.cnyPico=currentCny(total.usdPico,config.liveFx!);return days;
}

// Price the raw model first. Apply the same preset grouping as the private usage report after pricing.
export type PublicUsage={input:number;output:number;cached:number|null;reasoning:number|null};
export type PublicUsageRow=BillingEvent & {source:string;reasoning:number;reasoning_known:number};
export function publicUsageStatement(){
 return db().prepare(`SELECT day,source,model,cached_known,min(reasoning_known) reasoning_known,sum(input) input,sum(cached) cached,sum(output) output,sum(reasoning) reasoning,sum(total) total
   FROM events GROUP BY day,source,model,cached_known,cached>0,rowid >> ${PUBLIC_BUCKET_BITS},CASE WHEN total>${MAX_PUBLIC_GROUPED_TOKENS} THEN rowid END
   ORDER BY day`);
}
export function publicUsageDays(config:BillingConfig,rows:PublicUsageRow[]){
 type Acc={usage:PublicUsage;usd:bigint;cny:bigint;pricedTokens:number;unpricedTokens:number;cnyTokens:number;models:Map<string,{name:string;tokens:number;usd:bigint;unpricedTokens:number}>};
 const accs=new Map<string,Acc>();
 for(const e of rows){
  let entry=accs.get(e.day);
  if(!entry){entry={usage:{input:0,output:0,cached:0,reasoning:0},usd:BigInt(0),cny:BigInt(0),pricedTokens:0,unpricedTokens:0,cnyTokens:0,models:new Map()};accs.set(e.day,entry);}
  const day=entry.usage;day.input+=e.input;day.output+=e.output;
  day.cached=day.cached===null||e.cached_known===0?null:day.cached+e.cached;
  day.reasoning=day.reasoning===null||e.reasoning_known===0?null:day.reasoning+e.reasoning;
  const price=priceEvent(e,config);
  const priceUsd=BigInt(price.usdPico);
  entry.usd+=priceUsd;
  entry.cny+=BigInt(price.cnyPico);
  entry.pricedTokens+=price.pricedTokens;
  entry.unpricedTokens+=price.unpricedTokens;
  entry.cnyTokens+=price.cnyTokens;
  const id=reportModelName(e.source,e.model);
  const name=validModelName(id)?id:'未知模型';
  let model=entry.models.get(name);
  if(!model){model={name,tokens:0,usd:BigInt(0),unpricedTokens:0};entry.models.set(name,model);}
  model.tokens+=e.total;
  model.usd+=priceUsd;
  model.unpricedTokens+=price.unpricedTokens;
 }
 const days=new Map<string,{usage:PublicUsage;billing:BillingTotal;models:ModelUsage[]}>();
 for(const [dayKey,entry] of accs){
  const usdPico=String(entry.usd);
  const billing:BillingTotal={
   usdPico,
   cnyPico:config.liveFx?.rate?currentCny(usdPico,config.liveFx):String(entry.cny),
   pricedTokens:entry.pricedTokens,
   unpricedTokens:entry.unpricedTokens,
   cnyTokens:entry.cnyTokens,
  };
  const models:ModelUsage[]=[];
  for(const m of entry.models.values())models.push({name:m.name,tokens:m.tokens,usdPico:String(m.usd),unpricedTokens:m.unpricedTokens});
  days.set(dayKey,{usage:entry.usage,billing,models});
 }
 return days;
}
