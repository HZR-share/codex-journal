import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

// Use the real seeded SSR page so a return to an already hydrated screen
// exercises the "skip unchanged reads" path. All price writes are mocked.
const base='http://127.0.0.1:'+Number(process.env.PRIVATE_PORT||5173);
const browser=await chromium.launch({channel:'msedge'});
const results={};
try{
 for(const start of ['journal','usage','save-race','sync-race','other-device']){
  const page=await browser.newPage({viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const sample=await (await page.request.get(base+'/api/overview?source=all')).json();
  const fx=sample.liveFx;
  const quote={usdPico:'66000000000000',cnyPico:'479000000000000',pricedTokens:100,cnyTokens:100,unpricedTokens:0};
  let config={revision:1,prices:[{model:'fixture-price',effective:'2026-10-31',input:'2',cached:'0.1',output:'10',source:'自定义',verified:'2026-10-31'}],fx:[],liveFx:fx};
  const held=Promise.withResolvers(),started=Promise.withResolvers();
  let reads=0,writes=0,fees=0,overviews=0,home=0,usage=0;
  await page.route('**/api/**',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;
   if(path==='/api/billing/config'){
    if(req.method()==='GET'){
     const state=config;
     reads++;
     if(reads===2&&start.endsWith('-race')){
      started.resolve();
      await held.promise;
     }
     return route.fulfill({json:state});
    }
    const change=req.postDataJSON();
    if(change.action==='preview')return route.fulfill({json:{before:sample.fee,after:quote,affectedTokens:100,fingerprint:'safe-stub'}});
    assert.ok(change.action==='sync'||change.fingerprint==='safe-stub');
    writes++;
    config={...(change.config||config),revision:config.revision+1};
    return route.fulfill({json:{config,publication:'published',matched:1,updated:1}});
   }
   if(req.method()!=='GET')return route.abort();
   if(path==='/api/overview'){
    if(url.searchParams.get('view')==='fee'){
     fees++;
     return route.fulfill({json:{fee:quote}});
    }
    overviews++;
    return route.fulfill({json:{...sample,fee:quote}});
   }
   if(path==='/api/data'&&url.searchParams.get('scope')==='home')home++;
   if(path==='/api/usage')usage++;
   return route.continue();
  });
  const direct=start==='journal'||start==='usage';
  const nav=name=>page.locator('.sidebar nav').getByRole('button',{name,exact:true}).click();
  await page.goto(base+'/?page='+(direct?start:'billing')+'&date=2026-12-12',{waitUntil:'networkidle'});
  if(start==='journal')await nav('用量与费用');if(direct)await page.getByRole('button',{name:'费用明细',exact:true}).click();
  await page.getByRole('button',{name:'价格与汇率'}).click();
  await page.getByText('当前设置 v1',{exact:true}).waitFor();
  if(start!=='sync-race'){
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await page.getByRole('textbox',{name:'输入单价',exact:true}).fill('3.123456');
   await page.getByRole('button',{name:'预览变更'}).click();
   await page.getByRole('button',{name:'确认保存此版本'}).waitFor();
  }
  if(start==='other-device'){
   config={...config,revision:2};
   await page.getByRole('button',{name:'刷新数据'}).click();
   await page.getByText('当前设置 v2',{exact:true}).waitFor();
   results.obsoletePreview=await page.getByRole('button',{name:'确认保存此版本'}).isVisible();
   assert.equal(await page.getByRole('textbox',{name:'输入单价',exact:true}).inputValue(),'3.123456');
   assert.equal(writes,0);
  }else{
   if(!direct){
    await page.getByRole('button',{name:'刷新数据'}).click();
    await Promise.race([started.promise,page.waitForTimeout(2000).then(()=>{throw Error('Expected a background settings read');})]);
   }
   await page.getByRole('button',{name:start==='sync-race'?'从 models.dev 同步':'确认保存此版本'}).click();
   await page.getByText('当前设置 v2',{exact:true}).waitFor();
   assert.equal(writes,1);
   if(direct){
    const before={overviews,fees,usage,home};
    await nav(start==='journal'?'探索总览':'用量与费用');
    await page.waitForLoadState('networkidle');
    const selector=start==='journal'?'.fee-summary':'.usage-kpis .usage-kpi:nth-child(2)';
    await page.waitForFunction(selector=>{
     const text=document.querySelector(selector)?.textContent||'';
     return (selector!=='.fee-summary'||text.includes('$66.00'))&&text.includes('¥479.00');
    },selector,{timeout:3000});
    results[start]={overviews:overviews-before.overviews,fees:fees-before.fees,home:home-before.home,usage:usage-before.usage};
   }else{
    held.resolve();
    await page.waitForTimeout(200);
    results[start]=await page.getByText('当前设置 v2',{exact:true}).isVisible();
   }
  }
  assert.deepEqual(errors,[]);
  console.log(start,JSON.stringify(results[start]??results.obsoletePreview));
  await page.close();
 }
 assert.deepEqual(results,{journal:{overviews:1,fees:0,home:0,usage:0},usage:{overviews:0,fees:1,home:0,usage:0},
  'save-race':true,'sync-race':true,obsoletePreview:false});
 console.log('PASS: config reads cannot overwrite saved prices, stale previews are removed and only affected costs reload');
}finally{await browser.close();}
