import {billingConfig,saveBillingConfig} from './billing';
import {catalogPrices,catalogUrl} from './model-prices';
import {db,readBatch,setting} from './store';
import {modelOptionsQuery,type ModelOption} from './report-model';
import {dayKey} from './journal';

export async function syncModelPrices(force=false) {
    const today=dayKey();
    const [sync,rows]=await readBatch<[{value:string},ModelOption]>([
        db().prepare("SELECT value FROM settings WHERE key='model_price_sync'"),
        modelOptionsQuery(db()),
    ]);
    let previous:Record<string,unknown>|null=null;
    if(sync.length){try{previous=JSON.parse(sync[0].value);}catch{previous=null;}}
    const models=[...new Set(rows.map(row=>row.model))].sort();
    const antigravityModels=rows.filter(row=>row.source==='antigravity').map(row=>row.model).sort();
    if(!force&&previous?.day===today&&JSON.stringify(previous.models)===JSON.stringify(models)&&
        JSON.stringify(previous.antigravityModels??[])===JSON.stringify(antigravityModels))return;
    let catalog:Parameters<typeof catalogPrices>[0];
    try {
        const response=await fetch(catalogUrl,{headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(12000)});
        if(!response.ok)throw Error('HTTP '+response.status);
        catalog=await response.json() as typeof catalog;
    } catch(error) {
        throw Error('模型价格目录读取失败：'+(error instanceof Error?error.message:'连接失败').slice(0,140));
    }
    const antigravitySet=new Set(antigravityModels);
    let matched=0,updated=0;
    for(let attempt=0;attempt<2;attempt++){
        const config=await billingConfig();
        const computed=catalogPrices(catalog,config.prices,models,today,antigravitySet);
        matched=computed.matched;updated=computed.updated;
        if(!updated)break;
        try {
            await saveBillingConfig({...config,prices:computed.prices});
            break;
        } catch(error) {
            if(attempt===0&&error instanceof Error&&error.message.includes('新版本'))continue;
            throw error;
        }
    }
    const result={day:today,matched,updated,models};
    await setting('model_price_sync',{...result,antigravityModels});
    return result;
}

export async function refreshModelPrices() {
    try{await syncModelPrices();}catch{console.warn('模型价格同步未完成，下次同步时重试');}
}
