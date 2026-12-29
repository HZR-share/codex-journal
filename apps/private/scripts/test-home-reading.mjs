import {longDashboard} from './public-usage-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {AxeBuilder} from '@axe-core/playwright';
import {dataset,calendar,readingFixture,today} from './browser-ui-fixtures.mjs';
const browser=await chromium.launch({headless:true,channel:'msedge'}),results=[];
fs.mkdirSync('outputs/home-reading',{recursive:true});
try {
 for(const [kind,port] of [['private',5173],['public',5174]]){
  const data=structuredClone(dataset),usageCalendar=longDashboard(),errors=[];
  const body=Array.from({length:140},(_,i)=>`第${i}段：在尝试中整理想法，记录值得继续思考的问题。`).join('\n');
  data.notes.find(n=>n.day===today).body=body;
  const context=await browser.newContext({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:1366,height:978},deviceScaleFactor:1,timezoneId:'Asia/Shanghai'}),p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/api/**',r=>{const u=new URL(r.request().url());let json;
   const reading=readingFixture(u,kind,data);
   if(reading)json=reading;
   else if(u.pathname==='/api/data')json=data;
   else if(u.pathname==='/api/calendar')json=usageCalendar;
   else if(u.pathname==='/api/overview')json={days:calendar.days,tokens:1000,activeDays:10,tasks:3,projects:2,hasRecords:true,fee:{usdPico:'383380000000000',cnyPico:'2563070000000000',pricedTokens:1000,unpricedTokens:0,cnyTokens:1000}};
   else json={settings:{enabled:true},notes:[],projects:data.projects};
   return r.fulfill({json});
  });
  await p.goto(`http://127.0.0.1:${port}/`);await p.locator(kind==='public'?'.model-usage tfoot':'.note-title').waitFor();
  assert.equal(await p.locator('.calendar-panel').count(),0,'Removed panel must not remain hidden in the DOM');
  for(const [w,h] of [[1366,978],[1280,800],[1920,1080],[2560,1600],[2880,1800],[900,800],[390,844]]){
   await p.setViewportSize({width:w,height:h});await p.waitForTimeout(180);
   const m=await p.evaluate(()=>{const n=document.querySelector('.note-panel'),r=document.querySelector('.note-reading')||document.querySelector('.note-body');return {docHeight:document.documentElement.scrollHeight,docWidth:document.documentElement.scrollWidth,noteWidth:n.clientWidth,sectionWidth:document.querySelector('.journal-section').clientWidth,noteBottom:n.getBoundingClientRect().bottom,readHeight:r.clientHeight,readScroll:r.scrollHeight};});
   await p.screenshot({path:`outputs/home-reading/${kind}-${w}.png`,fullPage:w<900});
   assert.ok(m.docWidth<=w+1,JSON.stringify({kind,w,h,...m}));assert.ok(m.noteWidth>0&&m.noteWidth<=m.sectionWidth+1);
   if(w>=2560){assert.ok(m.docHeight<=h+1,JSON.stringify({kind,w,h,...m}));assert.ok(m.noteBottom<=h);assert.ok(m.readHeight>=50,JSON.stringify({kind,w,h,...m}));}
   assert.ok(m.readScroll>m.readHeight,'Long content has a usable scroll region');
   await p.screenshot({path:`outputs/home-reading/${kind}-${w}.png`,fullPage:w<900});results.push({kind,w,h,...m});
  }
  await p.setViewportSize({width:1366,height:978});
  assert.equal(await p.getByRole('region',{name:'所选范围统计'}).count(),1);
  const statBefore=await p.locator('.overview-stat-0 .stat-value').innerText();
  assert.equal(await p.locator('.home-dashboard>.heatmap-card').count(),1);assert.equal(await p.locator('.home-dashboard>.daily-trend-card').count(),1);
  assert.ok(!/仅计可识别|部分记录缺少|覆盖未完全确认|个项目 · 已知|个 · 已知/.test(await p.locator('main').innerText()));
  await p.getByRole('button',{name:kind==='private'?'阅读前一天':'前一天'}).click();
  await p.waitForURL(u=>u.searchParams.get('date')!==today);
  await p.getByRole('button',{name:kind==='private'?'阅读后一天':'后一天'}).click();
  await p.waitForURL(u=>u.searchParams.get('date')===today);
  await p.locator(kind==='public'?'.model-usage tfoot':'.note-title').waitFor();
  await p.getByRole('tab',{name:'今年',exact:true}).click();await p.getByRole('tab',{name:'全部',exact:true}).click();
  assert.equal(await p.locator('.overview-stat-0 .stat-value').innerText(),statBefore,'Date/heat range cannot change all-time totals');
  const axe=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();assert.deepEqual(axe.violations.map(v=>({id:v.id,nodes:v.nodes.length})),[]);
  if(kind==='private'){
   await p.setViewportSize({width:2560,height:1600});await p.getByRole('button',{name:'编辑',exact:true}).click();
   const save=p.getByRole('button',{name:'保存日记',exact:true});await save.scrollIntoViewIfNeeded();const b=await save.boundingBox();assert.ok(b.y>=0&&b.y+b.height<=1600);assert.equal(await p.evaluate(()=>document.documentElement.scrollHeight),1600);await p.getByRole('button',{name:'保留草稿并关闭',exact:true}).click();
  }
  await p.setViewportSize({width:2560,height:1600});
  data.notes=[];usageCalendar.days=[];await p.getByRole('button',{name:'刷新数据',exact:true}).click();await p.locator('.empty-note').waitFor();
  assert.equal(await p.evaluate(()=>document.documentElement.scrollHeight),1600,'An empty selected day also fits one screen');
  assert.deepEqual(errors,[]);await context.close();
 }
 fs.writeFileSync('outputs/home-reading/report.json',JSON.stringify(results,null,2));console.log('PASS: calendar panel removed, compact reading and independent chart cards, desktop one screen, internal long-note scrolling, date switching, all-time-only statistics, editor actions and axe on both sites');
}finally{await browser.close();}
