import {useCny} from './presentation.ts';
import {validModelName,type ModelUsage} from './public-model';
export type PublicBilling={usdPico:string;cnyPico:string;pricedTokens:number;unpricedTokens:number;cnyTokens:number};
export type PublicUsage={input:number;output:number;cached:number|null;reasoning:number|null};
export type PublicTotals={tasks:number;projects:number;tasksIncomplete:boolean;projectsIncomplete:boolean};

export const count=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
export const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const validDay=(day:unknown):day is string=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)
 &&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day;
export function validPeriod(key:unknown):key is string{
 if(typeof key!=='string')return false;
 if(/^year:\d{4}$/.test(key))return true;
 if(/^month:\d{4}-(?:0[1-9]|1[0-2])$/.test(key))return true;
 return /^(week|recent):/.test(key)&&validDay(key.slice(key.indexOf(':')+1));
}
export function validHours(hours:unknown,tokens:number):hours is number[]{
 return Array.isArray(hours)&&hours.length===24&&hours.every(count)&&hours.reduce((sum,n)=>sum+n,0)===tokens;
}
export function validBilling(v:unknown,tokens:number):v is PublicBilling{
 return isRecord(v)&&Object.keys(v).sort().join(',')==='cnyPico,cnyTokens,pricedTokens,unpricedTokens,usdPico'
  &&['usdPico','cnyPico'].every(k=>typeof v[k]==='string'&&/^(0|[1-9]\d{0,39})$/.test(v[k]))
  &&count(v.pricedTokens)&&count(v.unpricedTokens)&&count(v.cnyTokens)
  &&v.pricedTokens+v.unpricedTokens===tokens&&v.cnyTokens<=v.pricedTokens
  &&(v.pricedTokens!==0||v.usdPico==='0')&&(v.cnyTokens!==0||v.cnyPico==='0');
}
export function validUsage(u:unknown,tokens:number,billing:unknown):u is PublicUsage{
 return isRecord(u)&&Object.keys(u).sort().join(',')==='cached,input,output,reasoning'
  &&count(u.input)&&count(u.output)&&u.input+u.output===tokens
  &&(u.cached===null||count(u.cached)&&u.cached<=u.input)
  &&(u.reasoning===null||count(u.reasoning)&&u.reasoning<=u.output)&&validBilling(billing,tokens);
}
export function validTotals(t:unknown):t is PublicTotals{
 return isRecord(t)&&Object.keys(t).sort().join(',')==='projects,projectsIncomplete,tasks,tasksIncomplete'
  &&count(t.tasks)&&count(t.projects)&&typeof t.tasksIncomplete==='boolean'&&typeof t.projectsIncomplete==='boolean';
}

export function validModels(rows:unknown,tokens:number,billing:unknown):rows is ModelUsage[]{
 if(!validBilling(billing,tokens)||!Array.isArray(rows)||rows.length>500)return false;
 const seen=new Set<string>();
 let total=0,missing=0,usd=BigInt(0);
 for(const r of rows){
  if(!isRecord(r)||Object.keys(r).sort().join(',')!=='name,tokens,unpricedTokens,usdPico'
    ||!validModelName(r.name)||seen.has(r.name)
    ||!count(r.tokens)||!count(r.unpricedTokens)||r.unpricedTokens>r.tokens
    ||typeof r.usdPico!=='string'||!/^(0|[1-9]\d{0,39})$/.test(r.usdPico)
    ||(r.tokens===r.unpricedTokens&&r.usdPico!=='0'))return false;
  seen.add(r.name);
  total+=r.tokens;
  missing+=r.unpricedTokens;
  usd+=BigInt(r.usdPico);
 }
 return total===tokens&&missing===billing.unpricedTokens&&String(usd)===billing.usdPico;
}

export type DisplayModel = Omit<ModelUsage,'usdPico'> & {cnyPico:string|null;usdPico?:string};

// Validate both HTTP and tab-cache data, including older cached projections.
export function validDisplayModels(rows:unknown,tokens:number,billing:unknown):rows is DisplayModel[]{
 if(!validBilling(billing,tokens)||!Array.isArray(rows))return false;
 const seen=new Set<string>();
 let total=0,missing=0;
 for(const r of rows){
  if(!isRecord(r)||Object.keys(r).sort().join(',')!==(useCny?'cnyPico,name,tokens,unpricedTokens':'cnyPico,name,tokens,unpricedTokens,usdPico')
   ||!validModelName(r.name)||seen.has(r.name)
   ||!count(r.tokens)||!count(r.unpricedTokens)||r.unpricedTokens>r.tokens
   ||(r.cnyPico!==null&&(typeof r.cnyPico!=='string'||!/^(0|[1-9]\d{0,39})$/.test(r.cnyPico))))return false;
  seen.add(r.name);
  total+=r.tokens;
  missing+=r.unpricedTokens;
 }
 return total===tokens&&missing===billing.unpricedTokens&&(useCny||validModels(rows.map(({name,tokens,unpricedTokens,usdPico})=>({name,tokens,unpricedTokens,usdPico})),tokens,billing));
}
