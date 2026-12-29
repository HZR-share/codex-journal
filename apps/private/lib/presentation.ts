import {currency,unitsPerUsd} from './preferences.ts';
export const useCny=currency==='CNY';
export const unit=useCny?'¥':currency==='USD'?'$':currency+' ';
const scale=BigInt(1000000);
const multiplier=BigInt(Math.round(Number(unitsPerUsd)*1000000));
export function displayPico(usd:string){
 return String((BigInt(usd)*multiplier+BigInt(500000))/scale);
}
export function amountOf(row:{cnyPico:string;usdPico?:string}){
 return useCny||row.usdPico===undefined?row.cnyPico:displayPico(row.usdPico);
}
export function pricedCount(row:{cnyTokens:number;pricedTokens:number}){
 return useCny?row.cnyTokens:row.pricedTokens;
}
export function modelAmount(row:{cnyPico:string|null;usdPico?:string;tokens:number;unpricedTokens:number}){
 if(row.tokens>0&&row.tokens===row.unpricedTokens)return null;
 return useCny?row.cnyPico:row.usdPico===undefined?null:displayPico(row.usdPico);
}
export {currency,unitsPerUsd};
