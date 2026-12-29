import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const browser=await chromium.launch({channel:'msedge'});
try {
 for(const port of [5173,5174]){
  const page=await browser.newPage({viewport:{width:1240,height:900}});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+port+'/?page=usage',{waitUntil:'networkidle'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const chart=page.locator('.combined-analysis svg[role=slider]');
  assert.equal(await page.locator('.combined-reading').count(),0);
  const table=page.locator('.usage-detail-body tbody tr');
  const tooltip=page.locator('.usage-bar-tooltip');
  await chart.hover();
  assert.equal(await button('用量构成').count(),0);
  assert.match(await tooltip.innerText(),/当日用量[\s\S]*预估费用/);
  assert.doesNotMatch(await tooltip.innerText(),/累计/);
  assert.doesNotMatch(await page.locator('body').innerText(),/固定日期|已固定|缺汇率/);
  const openDay=async day=>{
   const view=page.locator('.usage-dashboard[data-day="'+day+'"][aria-busy=false]');
   await view.waitFor();
   assert.equal(await chart.count(),0);
   await view.locator('.model-shares tbody tr').first().waitFor();
   assert.match(await view.innerText(),/缓存输入/);
   assert.doesNotMatch(await view.innerText(),/活跃日均|单日峰值/);
  };
  const targetDay=await tooltip.locator('b').innerText();
  await chart.click();
  await openDay(targetDay);
  assert.equal(new URL(page.url()).searchParams.get('date'),targetDay);
  assert.equal(new URL(page.url()).searchParams.get('detail'),'1');
  const copied=await browser.newPage({viewport:{width:390,height:844}});
  await copied.goto(page.url(),{waitUntil:'networkidle'});
  await copied.locator('.usage-dashboard[data-day="'+targetDay+'"] .model-shares tbody tr').first().waitFor({timeout:6000});
  await copied.getByRole('button',{name:'返回趋势',exact:true}).click();
  await copied.locator('.combined-analysis svg[role=slider]').waitFor({timeout:6000});
  assert.equal(new URL(copied.url()).searchParams.has('detail'),false);
  await copied.close();
  await button('返回趋势').click();
  await chart.waitFor();
  const lastDay=await table.first().locator('th').innerText();
  await chart.press('End');
  await chart.press('Enter');
  await openDay(lastDay);
  await page.goBack();
  await chart.waitFor();
  await button('累计').click();
  await chart.press('End');
  assert.match(await tooltip.innerText(),/累计用量[\s\S]*累计费用/);
  assert.doesNotMatch(await tooltip.innerText(),/当日用量|预估费用/);
  const totals=await page.locator('.usage-kpi-number strong').allTextContents();
  assert.ok((await tooltip.innerText()).includes(totals[1]));
  assert.equal(await page.getByLabel('费用币种').count(),0);
  assert.match(await tooltip.innerText(),/¥/);
  assert.doesNotMatch(await tooltip.innerText(),/\$/);
  if(port===5174) assert.doesNotMatch(await page.locator('body').innerText(),/费用明细|价格与汇率/);
  for(const width of [320,390,767,1126,1240,2560,2880]){
   await page.setViewportSize({width,height:width>=2560?width*0.625:889});
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   const overflow=await page.evaluate(()=>{
    const panel=document.querySelector('.combined-analysis').getBoundingClientRect();
    return [...document.querySelectorAll('.combined-controls button')].filter(el=>{
     const r=el.getBoundingClientRect();
     return r.right>panel.right+1||r.bottom>panel.bottom+1||r.left<panel.left-1;
    }).map(el=>el.textContent);
   });
   assert.deepEqual(overflow,[],String(width)+' '+overflow.join(','));
  }
  await chart.hover();
  const day=await tooltip.locator('b').innerText();
  await chart.click();
  await openDay(day);
  await button('前一天').click();
  const yesterday=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
  await openDay(yesterday);
  await button('后一天').click();
  await openDay(day);
  if(port===5173){
   await button('费用明细').click();
   await page.locator('.billing-report[aria-busy="false"] tbody tr').first().waitFor();
   assert.ok((await page.locator('.billing-report tbody tr').first().innerText()).includes(day));
   await button('用量分析').click();
   await openDay(day);
  }
  await button('返回趋势').click();
  await chart.waitFor();
  assert.equal(await button('累计').getAttribute('aria-pressed'),'true');
  await chart.press('End');
  assert.match(await tooltip.innerText(),/¥/);
  assert.doesNotMatch(await tooltip.innerText(),/\$/);
  await button('近7天').click();
  await page.waitForFunction(()=>document.querySelectorAll('.usage-detail-body tbody tr').length===7);
  const row=table.first().locator('button');
  const latest=await row.innerText();
  await row.click();
  await openDay(latest);
  await button('返回趋势').click();
  await page.waitForFunction(()=>document.querySelectorAll('.usage-detail-body tbody tr').length===7);
  assert.equal(await button('近7天').getAttribute('aria-pressed'),'true');
  assert.deepEqual(errors,[]);
  await page.close();
  const noPrice=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'}});
  noPrice.setDefaultTimeout(6000);
  const raw={usdPico:'0',cnyPico:'0',pricedTokens:0,cnyTokens:0,unpricedTokens:500};
  const dayKey='2026-11-19',usage={input:400,output:100,cached:10,reasoning:0};
  await noPrice.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/calendar')return route.fulfill({json:{
    days:[{day:dayKey,tokens:500,billing:raw,usage,models:[{name:'sample',tokens:500,unpricedTokens:500,cnyPico:null}]}],
    coverage:[{start:dayKey,end:dayKey}],coverageApproximate:true,
   }});
   if(path==='/api/overview')return route.fulfill({json:{fee:{...raw,daily:[{...raw,day:dayKey}]}}});
   if(path==='/api/usage')return route.fulfill({json:{daily:[{day:dayKey,tokens:500,...usage}],summary:{total:500,tasks:0},availableModels:[],models:[{name:'sample',total:500}],projects:[],tasks:[],offset:0,nextOffset:null}});
   return route.continue();
  });
  await noPrice.goto('http://127.0.0.1:'+port+'/?page=usage',{waitUntil:'networkidle'});
  const single=noPrice.locator('.combined-analysis svg[role=slider]');
  await single.hover();
  assert.match(await noPrice.locator('.usage-bar-tooltip').innerText(),/预估费用\s+—/);
  assert.equal(await noPrice.locator('.daily-cost').innerText(),'—');
  await single.click();
  await noPrice.locator('.usage-dashboard[data-day] .usage-kpis').getByText('—',{exact:true}).waitFor();
  assert.doesNotMatch(await noPrice.locator('body').innerText(),/缺汇率|待汇率|未定价/);
  await noPrice.close();
  console.log('PASS merged usage',port);
 }
}finally{await browser.close();}
