import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {dataset,calendar,readingFixture,today} from './browser-ui-fixtures.mjs';
const output='outputs/reviews/2026-11-13/alignment';fs.mkdirSync(output,{recursive:true});
const fee={usdPico:'416900000000000',cnyPico:'2787650000000000',pricedTokens:1,unpricedTokens:0,cnyTokens:1};
const dailyMap=new Map();for(const e of dataset.events){const d=dailyMap.get(e.day)||{day:e.day,tokens:0,input:0,output:0,cached:0,reasoning:0};d.tokens+=e.total;d.input+=e.input;d.output+=e.output;d.cached+=e.cached??0;d.reasoning+=e.reasoning??0;dailyMap.set(e.day,d);}
const daily=[...dailyMap.values()].sort((a,b)=>a.day.localeCompare(b.day));const total=daily.reduce((s,d)=>s+d.tokens,0);
const usage={daily,summary:{total,tasks:dataset.events.length},availableModels:[...new Set(dataset.events.map(e=>e.model))],projects:dataset.projects.map(p=>({id:p.id,name:p.name,total:p.total})),models:[],tasks:dataset.events.slice(0,30),offset:0,nextOffset:null};
const overview={days:daily.map(({day,tokens})=>({day,tokens})),tokens:total,activeDays:daily.length,tasks:dataset.events.length,projects:dataset.projects.length,hasRecords:true,fee};
const publicCalendar={...calendar,days:calendar.days.map(d=>({...d,billing:{...fee,pricedTokens:d.tokens,cnyTokens:d.tokens},usage:d.usage}))};
const browser=await chromium.launch({headless:true,channel:'msedge'});const report=[];
try{
 for(const [site,port] of [['private',5173],['public',5174]]){
  const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},deviceScaleFactor:1,locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>{const p=new URL(route.request().url()).pathname;return route.fulfill({json:p==='/api/data'?dataset:p==='/api/overview'?overview:p==='/api/usage'?usage:p==='/api/calendar'?publicCalendar:readingFixture(new URL(route.request().url()),site)??{}});});
  for(const [width,height] of [[2560,1600],[2880,1800],[1706,978],[390,844]]){
   await page.setViewportSize({width,height});const measures={};
   for(const view of ['journal','usage']){
    if(view==='journal')await page.goto(`http://127.0.0.1:${port}/?page=journal&date=${today}`);
    else await page.locator(width>760?'.sidebar nav':'.mobile-nav').getByRole('button',{name:'用量与费用',exact:true}).click();
    await page.locator(view==='usage'?'.usage-daily-table tbody tr':'.overview-stat-0 .stat-value').first().waitFor();
    if(view==='journal')await page.waitForFunction(()=>document.querySelector('.overview-stat-0 .stat-value')?.textContent!=='—'&&!document.querySelector('.sync-status')?.textContent?.includes('正在更新'));
    await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(220);
    const m=await page.evaluate(view=>{
     const rect=selector=>{const e=document.querySelector(selector),r=e.getBoundingClientRect(),s=getComputedStyle(e);return {x:r.x,y:r.y,width:r.width,height:r.height,fontSize:s.fontSize,paddingLeft:s.paddingLeft,paddingRight:s.paddingRight};};
     return {main:rect('main'),heading:rect('.journal-page-heading'),title:rect('.journal-page-heading h1'),sync:rect('.journal-page-heading .topbar-right'),content:rect(view==='usage'?'.usage-dashboard':'.overview-range'),split:rect(view==='usage'?'.usage-trend-panel':'.daily-trend-card'),sectionTitle:rect(view==='usage'?'.usage-panel-heading h2':'.daily-trend-card h2'),number:rect(view==='usage'?'.usage-kpi-number strong':'.stat-value'),scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight};
    },view);measures[view]=m;
    assert.ok(m.scrollWidth<=width+1,JSON.stringify({site,width,view,overflow:m.scrollWidth}));
    if(width>=2560){assert.ok(m.scrollHeight<=height+1,JSON.stringify({site,width,view,vertical:m.scrollHeight}));assert.ok(Math.abs(m.title.y+m.title.height/2-m.sync.y-m.sync.height/2)<1,'Title and refresh controls must share a center line');}
    if(width>=2560)await page.screenshot({path:`${output}/${site}-${view}-${width}.png`,animations:'disabled'});
   }
   for(const key of ['x','width'])assert.ok(Math.abs(measures.journal.main[key]-measures.usage.main[key])<1,JSON.stringify({site,width,key,measures}));
   assert.equal(measures.journal.title.fontSize,measures.usage.title.fontSize);
   assert.ok(Math.abs(measures.journal.title.x-measures.usage.title.x)<1);
   assert.ok(Math.abs(measures.journal.title.y-measures.usage.title.y)<1,JSON.stringify({site,width,titles:[measures.journal.title,measures.usage.title]}));
   if(width>1099){assert.ok(Math.abs(measures.journal.split.width-measures.usage.split.width)<1,JSON.stringify({site,width,split:[measures.journal.split,measures.usage.split]}));assert.equal(measures.journal.number.fontSize,measures.usage.number.fontSize);assert.equal(measures.journal.sectionTitle.fontSize,measures.usage.sectionTitle.fontSize);}
   report.push({site,width,height,measures});
  }
  assert.deepEqual(errors,[]);await page.close();
 }
 fs.writeFileSync(`${output}/metrics.json`,JSON.stringify(report,null,2));console.log('PASS: both sites; matching page bounds, title baselines, number scales and split widths; one screen at 2560×1600 and 2880×1800; small-screen overflow checks');
}finally{await browser.close();}
