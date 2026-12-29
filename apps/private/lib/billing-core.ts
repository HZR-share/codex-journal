import {dayKey} from './journal.ts';
// USD/CNY amounts are integer picounits. Prices are decimal USD per million tokens.
export type Price = {model:string;effective:string;input:string;cached:string;output:string;source:string;verified:string};
export type Fx = {effective:string;rate:string};
export type BillingConfig = {revision:number;prices:Price[];fx:Fx[];liveFx?:import('./live-fx').LiveFx;priceAsOfDay?:string};
export type BillingTotal = {usdPico:string;cnyPico:string;pricedTokens:number;unpricedTokens:number;cnyTokens:number};
export type BillingEvent = {day:string;model:string;input:number;cached:number;output:number;total:number;cached_known?:number};
export const emptyTotal=():BillingTotal=>({usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:0,cnyTokens:0});
const microCache = new Map<string, bigint>();
const priceIndexCache = new WeakMap<Price[], {len:number; byModel:Map<string, Price[]>}>();
const fxCache = new WeakMap<Fx[], {len:number; sorted:Fx[]}>();

export function decimalMicro(value:string):bigint {
 const cached=microCache.get(value);
 if(cached!==undefined)return cached;
 if(!/^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(value))throw Error('单价或汇率格式无效：最多六位小数');
 const [whole,fraction='']=value.split('.');
 const result=BigInt(whole)*BigInt(1000000)+BigInt(fraction.padEnd(6,'0'));
 if(microCache.size<2048)microCache.set(value,result);
 return result;
}
function pricesForModel(list:Price[],model:string):Price[]{
 let entry=priceIndexCache.get(list);
 if(!entry||entry.len!==list.length){
  const byModel=new Map<string,Price[]>();
  for(const p of list){
   const group=byModel.get(p.model);
   if(group)group.push(p);else byModel.set(p.model,[p]);
  }
  for(const group of byModel.values())group.sort((a,b)=>b.effective.localeCompare(a.effective));
  entry={len:list.length,byModel};
  priceIndexCache.set(list,entry);
 }
 return entry.byModel.get(model)||[];
}
function sortedFx(list:Fx[]):Fx[]{
 let entry=fxCache.get(list);
 if(!entry||entry.len!==list.length){
  entry={len:list.length,sorted:[...list].sort((a,b)=>b.effective.localeCompare(a.effective))};
  fxCache.set(list,entry);
 }
 return entry.sorted;
}
export function eventPrice(event:BillingEvent,config:BillingConfig){
 const prices=pricesForModel(config.prices,event.model);
 const historical=prices.find(p=>p.effective<=event.day);
 if(historical)return {price:historical,currentPrice:false};
 const today=config.priceAsOfDay||dayKey();
 return {price:prices.find(p=>p.effective<=today),currentPrice:true};
}
export function priceEvent(event:BillingEvent,config:BillingConfig,match=eventPrice(event,config)):BillingTotal {
 const {price}=match;
 if(event.cached_known===0||!event.model||!price||(event.cached>0&&price.cached===''))return {...emptyTotal(),unpricedTokens:event.total};
 const usd=BigInt(event.input-event.cached)*decimalMicro(price.input)+(event.cached?BigInt(event.cached)*decimalMicro(price.cached):BigInt(0))+BigInt(event.output)*decimalMicro(price.output);
 const fx=config.liveFx!==undefined?(config.liveFx.rate?{rate:config.liveFx.rate}:undefined):sortedFx(config.fx).find(f=>f.effective<=event.day);
 return {usdPico:String(usd),cnyPico:fx?String(usd*decimalMicro(fx.rate)/BigInt(1000000)):'0',pricedTokens:event.total,unpricedTokens:0,cnyTokens:fx?event.total:0};
}
export function addTotal(a:BillingTotal,b:BillingTotal):BillingTotal{return {usdPico:String(BigInt(a.usdPico)+BigInt(b.usdPico)),cnyPico:String(BigInt(a.cnyPico)+BigInt(b.cnyPico)),pricedTokens:a.pricedTokens+b.pricedTokens,unpricedTokens:a.unpricedTokens+b.unpricedTokens,cnyTokens:a.cnyTokens+b.cnyTokens};}
export function money(pico:string):string {const n=BigInt(pico);if(n>BigInt(0)&&n<BigInt(10000000000))return '<0.01';const cents=(n+BigInt(5000000000))/BigInt(10000000000);return (cents/BigInt(100)).toLocaleString('zh-CN')+'.'+String(cents%BigInt(100)).padStart(2,'0');}
