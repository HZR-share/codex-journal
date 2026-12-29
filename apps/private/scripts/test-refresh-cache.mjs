import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dashboard} from './public-usage-fixture.mjs';
import {readingFixture, today} from './browser-ui-fixtures.mjs';

const browser = await chromium.launch({headless:true,...(process.env.JOURNAL_QA_BROWSER ? {executablePath:process.env.JOURNAL_QA_BROWSER} : {channel:'msedge'})});
try {
 for (const [kind,port] of [['private',process.env.PRIVATE_PORT||5173],['public',process.env.PUBLIC_PORT||5174]]) {
  const page = await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'});
  let mode='normal',version=1,blocked=0,release;
  let gate=Promise.resolve();
  const hold=()=>{mode='hold';blocked=0;gate=new Promise(resolve=>{release=resolve;});};
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   const relevant=kind==='private'?['/api/data','/api/overview','/api/notes'].includes(path):path==='/api/calendar';
   if(relevant && mode==='hold'){blocked++;await gate;}
   if(relevant && mode==='fail')return route.fulfill({status:503,json:{error:'测试刷新失败'}});
   if(kind==='public') {
    assert.equal(path,'/api/calendar');
    return route.fulfill({json:dashboard(version)});
   }
   const fixture=readingFixture(url,kind);
   if(fixture){if(fixture.note)fixture.note={...fixture.note,title:`${kind==='private'?'私人':'公开'}缓存手记 ${version}`};return route.fulfill({json:fixture});}
   if(path==='/api/overview')return route.fulfill({json:{days:[{day:today,tokens:version===1?123456:987654}],tokens:version===1?123456:987654,activeDays:1,tasks:3,projects:2,hasRecords:true,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:1,cnyTokens:0}}});
   return route.fulfill({json:{}});
  });
  const displayed=v=>kind==='private'?page.getByRole('heading',{name:'私人缓存手记 '+v}):page.locator('.model-usage tfoot td').first().getByText(dashboard(v,today).days.at(-1).tokens.toLocaleString('zh-CN'),{exact:true});
  await page.goto(`http://127.0.0.1:${port}/`,{waitUntil:'networkidle'});
  await displayed(1).waitFor();
  const stats=page.locator('.overview-stat .stat-value').first();
  await page.waitForFunction(()=>document.querySelector('.overview-stat .stat-value')?.textContent !== '—');
  const original=await stats.innerText();

  hold();
  await page.getByRole('button',{name:'刷新数据'}).first().click();
  await page.waitForFunction(()=>document.querySelector('button[aria-label="刷新数据"]')?.disabled);
  await page.waitForTimeout(100);
  assert.ok(blocked>0);
  assert.equal(await displayed(1).count(),1);
  assert.equal(await stats.innerText(),original);
  version=2;mode='normal';release();
  await displayed(2).waitFor();

  hold();
  await page.reload({waitUntil:'domcontentloaded'});
  await displayed(2).waitFor({timeout:15000});
  assert.ok(blocked>0,'reload should restore cache while requests are pending');
  assert.notEqual(await stats.innerText(),'—');
  if(kind==='private') assert.equal(await page.getByRole('button',{name:'编辑',exact:true}).isDisabled(),true,'cached private notes must be refreshed before editing');
  mode='fail';release();
  await page.getByText('更新失败 · 显示上次数据').first().waitFor();
  assert.equal(await displayed(2).count(),1);

  if(kind==='private'){
   hold();
   await page.getByLabel('筛选来源').click();
   await page.getByRole('option',{name:'Antigravity',exact:true}).click();
   await page.waitForTimeout(200);
   assert.equal(await stats.innerText(),'—','a different filter must not display the previous total');
   mode='normal';release();
  }
  await page.close();
  console.log(`${kind}: refresh, reload, failure, and cache isolation passed`);
 }
} finally { await browser.close(); }
