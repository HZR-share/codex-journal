import {timeZone} from './preferences.ts';
import {dayKey} from './journal';
export type ReportFilters = {preset?:string;source:string; from:string; to:string; project:string; model:string};
type ExportTask = {thread?:string;id?:string};
type ReportPage = {
    tasks:ExportTask[]; nextOffset:number|null; snapshot:string;
    taskCount?:number; summary?:{tasks?:number}; revision?:number; liveFx?:{rate?:string|null};
};
const incomplete='导出数据不完整或已变化，请重新导出';

export async function downloadReport(kind:'usage'|'billing',filters:ReportFilters) {
    const {source,from,to,project,model}=filters;
    const params=new URLSearchParams({source,from,to,project,model,offset:'0',export:'1'});
    if(kind==='usage'&&!filters.to) params.set('to',dayKey());
    async function readPage():Promise<ReportPage> {
        const signal=typeof AbortSignal!=='undefined'&&'timeout' in AbortSignal?AbortSignal.timeout(30_000):undefined;
        const response=await fetch('/api/'+kind+'?'+params,{cache:'no-store',...(signal?{signal}:{})});
        const body=await response.json().catch(()=>null) as (ReportPage & {error?:string})|null;
        if(!response.ok||!body) throw Error(body?.error||'导出失败，请重试');
        return body;
    }
    const report=await readPage();
    const count=(page:ReportPage)=>kind==='billing'?page.taskCount:page.summary?.tasks;
    const expected=count(report);
    if(expected===undefined || !Number.isSafeInteger(expected) || expected<0 || !/^[a-f0-9]{64}$/.test(report.snapshot))
        throw Error(incomplete);
    const tasks:ExportTask[]=[];
    const seen=new Set<string>();
    let page=report;
    while(true) {
        if(page.snapshot!==report.snapshot || count(page)!==expected || !Array.isArray(page.tasks))
            throw Error(incomplete);
        if(kind==='billing' && (page.revision!==report.revision || page.liveFx?.rate!==report.liveFx?.rate))
            throw Error('价格或汇率已更新，请重新导出');
        for(const task of page.tasks){
            const key=kind==='billing'?task?.id:task?.thread;
            if(!key || seen.has(key))throw Error(incomplete);
            seen.add(key);
            tasks.push(task);
        }
        if(page.nextOffset===null){
            if(tasks.length!==expected)throw Error(incomplete);
            break;
        }
        if(!page.tasks.length || page.nextOffset!==tasks.length || tasks.length>=expected)throw Error(incomplete);
        params.set('offset',String(tasks.length));
        params.set('snapshot',report.snapshot);
        page=await readPage();
    }
    const metadata=kind==='billing'?{timezone:timeZone,amountUnit:'picounits',estimate:true}:{timezone:timeZone,scope:'已同步记录累计'};
    const url=URL.createObjectURL(new Blob([JSON.stringify({...report,tasks,nextOffset:null,filters,...metadata},null,2)],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;
    link.download=kind==='billing'?'codex-billing.json':'codex-usage-all.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}
