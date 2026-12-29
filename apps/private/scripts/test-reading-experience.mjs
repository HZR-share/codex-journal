import {dashboard} from './public-usage-fixture.mjs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dataset as seed,calendar as seedCalendar,readingFixture,today} from './browser-ui-fixtures.mjs';

const browser=await chromium.launch({headless:true,channel:'msedge'});
try {
 for (const [site,url] of [['personal','http://127.0.0.1:5173'],['public','http://127.0.0.1:5174']]) {
  const data=structuredClone(seed),calendar=site==='public'?dashboard():structuredClone(seedCalendar);
  const lastMonth=new Date(today+'T12:00:00Z');
  lastMonth.setUTCMonth(lastMonth.getUTCMonth()-1,15);
  const uncovered=lastMonth.toISOString().slice(0,10);
  const coverage=[{start:today,end:today}];
  data.coverage=coverage; calendar.coverage=coverage;
  calendar.coverageApproximate=false;
  calendar.days=calendar.days.filter(d=>d.day!==uncovered);
  let fail=false;
  const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:1440,height:900},timezoneId:'Asia/Shanghai',locale:'zh-CN'});
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   const reading=readingFixture(url,site==='public'?'public':'private',data);
   if(fail && (path==='/api/calendar'||path==='/api/data')) return route.fulfill({status:500,json:{error:'测试刷新失败'}});
   const total=calendar.days.reduce((sum,d)=>sum+d.tokens,0);
   const overview={days:calendar.days,tokens:total,activeDays:calendar.days.length,tasks:4,projects:3,hasRecords:true,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:total,cnyTokens:0}};
   return route.fulfill({json:reading??(path==='/api/calendar'?calendar:overview)});
  });
  await page.goto(url);
  await page.locator(site==='public'?'.model-usage tfoot':'.note-title').waitFor();
  assert.equal(await page.locator('.calendar-footer').count(),0);
  assert.equal(await page.getByText('范围按首尾汇总', {exact:false}).count(),0);
  await page.getByRole('tab',{name:'今年',exact:true}).click();
  const active=page.locator('.activity-cell[tabindex="0"]');
  assert.equal(await active.count(),1,'year heatmap has one tab stop');
  await active.focus();
  const before=await active.getAttribute('data-day');
  await page.keyboard.press('ArrowUp');
  const focused=await page.locator('.activity-cell:focus').getAttribute('data-day');
  assert.notEqual(focused,before,'arrow keys move within the heatmap');
  await page.keyboard.press('Enter');
  await page.waitForURL(u=>u.searchParams.get('date')===focused);
  await page.getByRole('button',{name:'回到今天',exact:true}).click();
  await page.waitForURL(u=>u.searchParams.get('date')===today);
  const reader=page.locator(site==='public'?'.model-usage tfoot':'.note-title');
  await reader.waitFor();
  const previousTitle=await reader.innerText();
  fail=true;
  await page.getByRole('button',{name:'刷新数据',exact:true}).click();
  await page.getByText('更新失败 · 显示上次数据').first().waitFor();
  assert.equal(await reader.innerText(),previousTitle);
  fail=false;
  await page.getByRole('button',{name:'刷新数据',exact:true}).click();
  await page.getByText('更新失败 · 显示上次数据').first().waitFor({state:'hidden'});
  const uncoveredCell=page.locator('.activity-cell[data-day="'+uncovered+'"]');
  if(uncovered.startsWith(today.slice(0,4))){
   assert.match(await uncoveredCell.getAttribute('aria-label'),/暂无记录|无覆盖|未同步/);
  }
  await page.setViewportSize({width:720,height:450});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'200% equivalent viewport must not overflow horizontally');
  await page.close();console.log('PASS reading experience:',site);
 }
} finally {await browser.close();}
