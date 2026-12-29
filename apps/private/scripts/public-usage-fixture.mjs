import assert from 'node:assert/strict';
import {addDays} from '../lib/journal.ts';
import {today} from './browser-ui-fixtures.mjs';

export function dashboard(version=1, end=today) {
 const days=Array.from({length:50},(_,i)=>{
  const day=addDays(end,i-49), tokens=10000*version+100*i;
  const billed=tokens-200;
  return {day,tokens,usage:{input:billed,output:200,cached:400,reasoning:null},
   billing:{pricedTokens:billed,unpricedTokens:200,cnyTokens:billed,usdPico:'1000000000000',cnyPico:'7000000000000'},
   models:[
    {name:'gpt-6-astra',tokens:billed,cnyPico:'7000000000000',unpricedTokens:0},
    {name:'vendor/新模型-v2',tokens:200,cnyPico:'0',unpricedTokens:200}
   ]};
 });
 return {days,coverage:[{start:days[0].day,end}],coverageApproximate:true,totals:{tasks:7,projects:2,tasksIncomplete:false,projectsIncomplete:false}};
}
// An intentionally wide model table. Row and footer values reconcile exactly.
export function longDashboard(end=today) {
 const data=dashboard(1,end), row=data.days.at(-1);
 const models=Array.from({length:24},(_,i)=>({
  name:'vendor/Model-'+i+'-preview',tokens:123456789012,cnyPico:'864197523084000000',unpricedTokens:0
 }));
 const tokens=models.reduce((sum,m)=>sum+m.tokens,0);
 // The daily aggregate retains USD. Visitor-facing model rows carry only CNY.
 const usdPico=String(BigInt(models.length)*BigInt('123456789012000000'));
 const cnyPico=String(models.reduce((value,m)=>value+BigInt(m.cnyPico),BigInt(0)));
 Object.assign(row,{tokens,models,usage:{input:tokens,output:0,cached:0,reasoning:0},
  billing:{pricedTokens:tokens,unpricedTokens:0,cnyTokens:tokens,usdPico,cnyPico}});
 return data;
}

export async function assertModelDay(page,expected) {
 const region=page.locator('.note-panel[aria-label="'+expected.day+' 模型用量"] .model-usage');
 await region.locator('tfoot').waitFor({timeout:5000});
 const rows=await region.locator('tbody tr').evaluateAll(trs=>trs.map(r=>Array.from(r.cells,c=>c.innerText)));
 assert.equal(rows.length,2);
 assert.deepEqual(rows[0],['gpt-6-astra',(expected.tokens-200).toLocaleString('zh-CN'),'¥7.00']);
 assert.deepEqual(rows[1],['vendor/新模型-v2','200','—']);
 assert.equal(await region.locator('tfoot td').first().innerText(),expected.tokens.toLocaleString('zh-CN'));
 assert.equal(await region.locator('tfoot td').last().innerText(),'¥7.00');
 assert.equal(await page.locator('.note-title,.note-body').count(),0);
}

