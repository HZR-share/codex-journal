import {syncModelPrices} from '../../../../lib/model-price-sync';
import {db,json,body,writeGuard,errorResponse} from '../../../../lib/store';
import {billingContext,saveBillingConfig,validateConfig} from '../../../../lib/billing';
import {priceEvent,type BillingEvent,type BillingTotal} from '../../../../lib/billing-core';
import {reconcilePublicCalendar} from '../../../../lib/public-calendar';
export async function GET(){try{return json(await billingContext());}catch(e){return errorResponse(e);}}
export async function POST(req:Request){try{
 writeGuard(req);const b=await body(req);if(b.action==='sync'){
   const result=await syncModelPrices(true);
   let publication='published';try{publication=await reconcilePublicCalendar();}catch{publication='retry';}
   return json({...result,config:await billingContext(),publication});
 }
 if(!['preview','save'].includes(b.action))throw Error('无效操作');validateConfig(b.config);
const old=await billingContext();if(old.revision!==b.config.revision)return json({error:'价格已有新版本，请刷新后再试'},409);
 const nextConfig={...b.config,liveFx:old.liveFx,priceAsOfDay:old.priceAsOfDay};
 const rows=(await db().prepare('SELECT day,model,input,cached,output,total,cached_known FROM events').all<BillingEvent>()).results;
 let beforeUsd=BigInt(0),beforeCny=BigInt(0),beforePriced=0,beforeUnpriced=0,beforeCnyTokens=0;
 let afterUsd=BigInt(0),afterCny=BigInt(0),afterPriced=0,afterUnpriced=0,afterCnyTokens=0;
 let affectedTokens=0;
 for(const e of rows){
  const a=priceEvent(e,old),c=priceEvent(e,nextConfig);
  beforeUsd+=BigInt(a.usdPico);beforeCny+=BigInt(a.cnyPico);beforePriced+=a.pricedTokens;beforeUnpriced+=a.unpricedTokens;beforeCnyTokens+=a.cnyTokens;
  afterUsd+=BigInt(c.usdPico);afterCny+=BigInt(c.cnyPico);afterPriced+=c.pricedTokens;afterUnpriced+=c.unpricedTokens;afterCnyTokens+=c.cnyTokens;
  if(a.usdPico!==c.usdPico||a.cnyPico!==c.cnyPico||a.pricedTokens!==c.pricedTokens||a.unpricedTokens!==c.unpricedTokens||a.cnyTokens!==c.cnyTokens)affectedTokens+=e.total;
 }
 const before:BillingTotal={usdPico:String(beforeUsd),cnyPico:String(beforeCny),pricedTokens:beforePriced,unpricedTokens:beforeUnpriced,cnyTokens:beforeCnyTokens};
 const after:BillingTotal={usdPico:String(afterUsd),cnyPico:String(afterCny),pricedTokens:afterPriced,unpricedTokens:afterUnpriced,cnyTokens:afterCnyTokens};
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({config:{revision:b.config.revision,prices:b.config.prices,fx:b.config.fx},before:{...before,cnyPico:"0",cnyTokens:0},after:{...after,cnyPico:"0",cnyTokens:0}})));
 const fingerprint=Array.from(new Uint8Array(hash)).map(n=>n.toString(16).padStart(2,'0')).join('');
 if(b.action==='preview')return json({before,after,affectedTokens,fingerprint});
 if(b.fingerprint!==fingerprint)return json({error:'记录或价格已变化，请重新预览'},409);
 let config;try{config=await saveBillingConfig(b.config);}catch(e){if((e as Error).message.includes('新版本'))return json({error:(e as Error).message},409);throw e;}
 let publication='published';try{publication=await reconcilePublicCalendar();}catch{publication='retry';}return json({config,publication});
 }catch(e){return errorResponse(e);}}
