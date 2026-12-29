import {timeZone} from './preferences.ts';
export const TZ=timeZone;
const dayFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'});
export function dayKey(d:Date|number=new Date()){return dayFormatter.format(d);}
export function dayDate(s:string){return new Date(s+'T12:00:00Z');}
export function addDays(s:string,n:number){const d=dayDate(s);d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
export function monday(s:string){return addDays(s,-((dayDate(s).getUTCDay()+6)%7));}
export function daysBetween(a:string,b:string){const out:string[]=[];for(let s=a;s<=b;s=addDays(s,1))out.push(s);return out;}
export function fmt(n:number){if(n>=1e6)return (n/1e6).toFixed(n>=1e7?1:2)+'M';if(n>=1000)return (n/1000).toFixed(n>=1e5?0:1)+'K';return String(n);}
export function heat(n:number,max:number){return n<=0?0:Math.min(4,Math.max(1,Math.ceil(Math.sqrt(n/Math.max(max,1))*4)));}
