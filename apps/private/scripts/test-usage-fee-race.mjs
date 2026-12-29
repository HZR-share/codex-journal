import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dataset,today} from './browser-ui-fixtures.mjs';

const browser=await chromium.launch({channel:'msedge'});
try{
 const page=await browser.newPage({viewport:{width:2560,height:1600},extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'}});
 page.setDefaultTimeout(5000);
 let fail=true,usageReads=0,feeReads=0;
 const usageGate=Promise.withResolvers(),feeGate=Promise.withResolvers(),sentFee=Promise.withResolvers(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),source=url.searchParams.get('source');
  const n={all:1,codex:2,antigravity:3}[source];
  const tokens=n*111;
  if(url.pathname==='/api/data')return route.fulfill({json:dataset});
  if(url.pathname==='/api/overview'){
   feeReads++;
   if(source==='codex')await feeGate.promise;
   if(source==='antigravity'&&fail)return route.fulfill({status:503,json:{error:'暂时不可用'}});
   const fee={usdPico:String(n*1e12),cnyPico:String(n*7e12),pricedTokens:tokens,unpricedTokens:0,cnyTokens:tokens};
   await route.fulfill({json:{fee}});
   if(source==='antigravity')sentFee.resolve();
   return;
  }
  if(url.pathname==='/api/usage'){
   usageReads++;
   if(source==='antigravity')await usageGate.promise;
   const daily=[{day:today,input:tokens-11,output:11,tokens,cached:1,reasoning:1}];
   return route.fulfill({json:{daily,summary:{total:tokens,tasks:1},availableModels:[],projects:[],models:[],tasks:[],offset:0,nextOffset:null}});
  }
  return route.abort();
 });
 const select=async name=>{
  await page.getByLabel('累计用量来源',{exact:true}).click();
  await page.getByRole('option',{name,exact:true}).click();
 };
 const tokens=n=>page.locator('.usage-kpi-number strong[title="'+n+'"]').waitFor();
 const amount=async()=>page.locator('.usage-kpis .usage-kpi:nth-child(2) strong').first().textContent({timeout:350}).catch(()=>null);
 const priced=n=>page.locator('.usage-kpis .usage-kpi:nth-child(2)').getByText('¥'+n*7+'.00',{exact:true}).waitFor();
 await page.goto('http://127.0.0.1:'+(process.env.PRIVATE_PORT||5173)+'/?page=usage',{waitUntil:'networkidle'});
 await tokens(111);await priced(1);
 await select('Codex');await tokens(222);
 const newUsageOldCost=await amount();
 feeGate.resolve();await priced(2);
 await select('Antigravity');await sentFee.promise;
 await page.waitForTimeout(180);
 await tokens(222);
 const oldUsageNewCost=await amount();
 usageGate.resolve();await tokens(333);await priced(3);
 await select('Antigravity');await tokens(444);
 const retry=page.getByRole('button',{name:'重试费用'});
 const canRetry=await retry.waitFor({timeout:1500}).then(()=>true,()=>false);
 if(canRetry){
  for(const [width,height] of [[2560,1600],[2880,1800],[390,844],[320,740]]){
   await page.setViewportSize({width,height});
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const layout=await page.locator('.usage-kpis .usage-kpi:nth-child(2)').evaluate(box=>{
    const panel=box.closest('.usage-kpis');
    return {width:document.documentElement.scrollWidth,docHeight:document.documentElement.scrollHeight,
     clipped:box.scrollWidth>box.clientWidth+1||box.getBoundingClientRect().bottom>panel.getBoundingClientRect().bottom+1};
   });
   assert.ok(layout.width<=width+1&&!layout.clipped&&(width<2560||layout.docHeight<=height+1),JSON.stringify({width,height,...layout}));
  }
  const before={usageReads,feeReads};
  fail=false;
  await retry.click();
  await priced(4);
  assert.deepEqual({usageReads,feeReads},{...before,feeReads:before.feeReads+1});
 }
 console.log(JSON.stringify({newUsageOldCost,oldUsageNewCost,canRetry,usageReads,feeReads}));
 assert.ok(newUsageOldCost===null||newUsageOldCost==='—','The selected source cannot show the previous amount');
 assert.equal(oldUsageNewCost,'¥14.00','The retained usage report and its known cost must refer to the same filters');
 assert.ok(canRetry,'A failed cost lookup can be retried independently');
 assert.deepEqual(errors,[]);
 console.log('PASS: both response orders preserve usage and cost alignment, failed fees retry independently');
}finally{await browser.close();}
