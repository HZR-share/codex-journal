import type {Price} from './billing-core';
import {antigravityBaseModel} from './report-model';

type CatalogModel={cost?:{input?:number;cache_read?:number;output?:number}};
type Catalog=Record<string,{models?:Record<string,CatalogModel>}>;
type Rates=Pick<Price,'input'|'cached'|'output'>;

const modelOwners = [
    ['claude-','anthropic'],['gemini-','google'],['grok-','xai'],
    ['qwen','alibaba'],['qwq','alibaba'],
] as const;

export const catalogUrl='https://models.dev/api.json';

function formatRate(value:unknown):string|undefined {
    if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>=1_000_000)return;
    const raw=String(value);
    if(/^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(raw))return raw;
    // Small valid 6-decimal numbers like 0.000001 stringify as "1e-6".
    const scaled=Math.round(value*1_000_000);
    if(Math.abs(value*1_000_000-scaled)>1e-6)return;
    const fixed=value.toFixed(6).replace(/\.?0+$/,'');
    return /^(0|[1-9]\d{0,5})(\.\d{1,6})?$/.test(fixed)?fixed:undefined;
}

function readRates(model?:CatalogModel):Rates|undefined {
    const cost=model?.cost;
    if(!cost)return;
    const input=formatRate(cost.input),output=formatRate(cost.output);
    if(input===undefined||output===undefined)return;
    return {input,cached:formatRate(cost.cache_read)??'',output};
}

function ownModel(models:Record<string,CatalogModel>|undefined,key:string):CatalogModel|undefined {
    return models&&Object.hasOwn(models,key)?models[key]:undefined;
}

function lookup(catalog:Catalog,model:string,antigravity:boolean):Rates|undefined {
    const slash=model.indexOf('/');
    const provider=slash<0?'':model.slice(0,slash);
    const id=provider?model.slice(slash+1):model;
    // Antigravity labels model reasoning presets separately from the underlying API model.
    const baseId=antigravity?id.replace(/-(?:minimal|low|medium|high|xhigh|max)$/,''):id;
    const ids=new Set([id,baseId,antigravity?antigravityBaseModel(id):id]);
    if(provider){
        const entries=Object.hasOwn(catalog,provider)?catalog[provider]?.models:undefined;
        for(const candidate of ids){
            const rates=readRates(ownModel(entries,candidate))??readRates(ownModel(entries,provider+'/'+candidate));
            if(rates)return rates;
        }
        return;
    }

    const owner=modelOwners.find(([prefix])=>id.startsWith(prefix))?.[1];
    const prefix=id.split('-',1)[0];
    const preferred=owner??(Object.hasOwn(catalog,prefix)?prefix:'openai');
    const preferredModels=Object.hasOwn(catalog,preferred)?catalog[preferred]?.models:undefined;
    for(const candidate of ids){
        const rates=readRates(ownModel(preferredModels,candidate));
        if(rates)return rates;
    }
    for(const candidate of ids){
        const rates=Object.values(catalog).flatMap(entry=>{
            const models=entry?.models;
            const price=readRates(ownModel(models,candidate))??readRates(ownModel(models,preferred+'/'+candidate));
            return price?[price]:[];
        });
        if(!rates.length)continue;
        const [{input,output}]=rates;
        const cacheRates=new Set(rates.map(row=>row.cached).filter(Boolean));
        // A bare identifier is safe to use across providers only when the listed rates agree.
        if(rates.some(row=>row.input!==input||row.output!==output)||cacheRates.size>1)return;
        return {input,output,cached:[...cacheRates][0]??''};
    }
}

export function catalogPrices(catalog:Catalog,existing:Price[],models:string[],today:string,antigravityModels:ReadonlySet<string>=new Set()) {
    if(!catalog||typeof catalog!=='object'||Array.isArray(catalog)||!Object.values(catalog).some(p=>p?.models&&Object.keys(p.models).length))throw Error('模型价格目录无效');
    const prices=[...existing];
    let matched=0,updated=0;
    for(const model of new Set([...models,...existing.map(p=>p.model)])) {
        if(!model)continue;
        const rates=lookup(catalog,model,antigravityModels.has(model));
        if(!rates)continue;
        matched++;
        const latest=existing.filter(p=>p.model===model&&p.effective<=today).sort((a,b)=>b.effective.localeCompare(a.effective))[0];
        if(latest?.source==='自定义')continue;
        // Retain a fully specified price while the upstream entry omits the cache rate.
        if(latest?.cached&&rates.cached==='')continue;
        if(latest?.source===catalogUrl&&latest.input===rates.input&&latest.cached===rates.cached&&latest.output===rates.output)continue;
        const row={model,...rates,effective:today,verified:today,source:catalogUrl};
        const index=prices.findIndex(p=>p.model===model&&p.effective===today);
        if(index<0)prices.push(row);
        else prices[index]=row;
        updated++;
    }
    return {prices,matched,updated};
}
