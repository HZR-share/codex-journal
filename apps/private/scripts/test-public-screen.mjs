import fs from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {today} from './browser-ui-fixtures.mjs';
import {dashboard,assertModelDay} from './public-usage-fixture.mjs';
const calendar=dashboard(),calls=[];
fs.mkdirSync('outputs',{recursive:true});
const browser=await chromium.launch({headless:true,channel:'msedge'});
try{
 const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:1118,height:978},deviceScaleFactor:1,timezoneId:'Asia/Shanghai'});
 await page.route('**/api/**',route=>{
  const url=new URL(route.request().url());
  calls.push(url.pathname+url.search);
  return route.fulfill({json:calendar});
 });
 await page.goto('http://127.0.0.1:'+(process.env.PUBLIC_PORT||5174)+'/?date='+today);
 await assertModelDay(page,calendar.days.at(-1));
 // Negative controls prove the normal assertion cannot pass on another
 // day's data or if a model row disappears.
 await assert.rejects(assertModelDay(page,{...calendar.days.at(-1),day:calendar.days.at(-2).day}),/Timeout/);
 const missing=page.locator('.model-usage tbody tr').last();
 await missing.evaluate(node=>{window.withheld=node;node.remove();});
 await assert.rejects(assertModelDay(page,calendar.days.at(-1)),assert.AssertionError);
 await page.locator('.model-usage tbody').evaluate(node=>{node.appendChild(window.withheld);delete window.withheld;});
 await assertModelDay(page,calendar.days.at(-1));
 await page.locator('.sidebar-projects .project-link').first().waitFor();
 const results=[];
 for(const [width,height] of [[1118,978],[1280,800],[1440,900],[1512,982],[1654,978],[1920,1080],[2560,1600],[2880,1800]]){
  await page.setViewportSize({width,height});
  for(const label of ['今年','全部']){
   const tab=page.getByRole('tab',{name:label,exact:true});
   await tab.click();
   assert.equal(await tab.getAttribute('aria-selected'),'true');
   const reader=page.getByRole('region',{name:'分模型用量和估算费用'});
   const m=await reader.evaluate(el=>({
    height:innerHeight,document:document.documentElement.scrollHeight,width:innerWidth,
    documentWidth:document.documentElement.scrollWidth,
    heatmap:document.querySelector('.heatmap-card').getBoundingClientRect().bottom,
    note:document.querySelector('.note-panel').getBoundingClientRect().bottom,
    readingHeight:el.clientHeight,readingScroll:el.scrollHeight,
   }));
   assert.ok(m.documentWidth<=width+1&&m.readingHeight>0,JSON.stringify({width,height,label,...m}));
   if(width>=2560)assert.ok(m.document<=height+1&&m.heatmap<=height&&m.note<=height,JSON.stringify({width,height,label,...m}));
   results.push({width,height,label,...m});
  }
  const link=page.locator('.sidebar-projects .project-link').last();
  const reading=await link.innerText();
  assert.ok(reading.trim());
  await link.click();
  await page.waitForURL(u=>u.searchParams.get('date')!==today);
  await assertModelDay(page,calendar.days.at(-5));
  await page.getByRole('button',{name:'回到今天',exact:true}).click();
  await page.waitForURL(u=>u.searchParams.get('date')===today);
  await assertModelDay(page,calendar.days.at(-1));
  await page.screenshot({path:`outputs/public-live-${width}.png`});
 }
 assert.deepEqual(calls,['/api/calendar?view=dashboard']);
 fs.writeFileSync('outputs/public-live-screen-report.json',JSON.stringify(results,null,2));
 console.log('PASS: synthetic public fixtures, 8 desktop sizes, both heatmap scopes, model details, date switches without requests and wide-screen layout');
}finally{await browser.close();}
