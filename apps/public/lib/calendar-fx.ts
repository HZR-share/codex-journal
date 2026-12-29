import * as workers from 'cloudflare:workers';
import {memoryFxCache,type LiveFx,type DeferFx} from './live-fx';

export const calendarFx=memoryFxCache(async()=>{
 const row=await workers.env.DB!.prepare('SELECT payload FROM fx_cache WHERE id=1').first<{payload:string}>();
 if(!row)return null;
 try{return JSON.parse(row.payload) as LiveFx;}catch{return null;}
},async value=>{
 await workers.env.DB!.prepare(`INSERT INTO fx_cache(id,payload) VALUES(1,?)
  ON CONFLICT(id) DO UPDATE SET payload=excluded.payload
  WHERE NOT json_valid(fx_cache.payload) OR COALESCE(json_extract(fx_cache.payload,'$.checkedAt'),'')<=?`)
  .bind(JSON.stringify(value),value.checkedAt).run();
});
export const readCalendarFx=()=>calendarFx.read(Reflect.get(workers,'waitUntil') as DeferFx|undefined);
