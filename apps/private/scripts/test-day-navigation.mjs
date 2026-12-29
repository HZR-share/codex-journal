import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {dashboard,assertModelDay,longDashboard} from './public-usage-fixture.mjs';
import {dataset,readingFixture} from './browser-ui-fixtures.mjs';
import {addDays} from '../lib/journal.ts';

const browser=await chromium.launch({channel:'msedge'});
const end='2027-02-01';
const from='2027-01-25';
const day=n=>'2026-12-0'+n;
const errors=[];
const prepare=async (pub,calendar,options={})=>{
 const page=await browser.newPage({
  viewport:{width:1440,height:900},timezoneId:'Asia/Hong_Kong',reducedMotion:'reduce',
  extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},...options
 });
 page.setDefaultTimeout(6000);
 await page.clock.setFixedTime(new Date(end+'T02:00:00+08:00'));
 await page.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true}}));
 const calls=[];
 const fixture=structuredClone(dataset);
 fixture.coverage=calendar.coverage;
 fixture.years=[2026,2027];
 fixture.notes=calendar.days.map(d=>({...fixture.notes.at(-1),day:d.day,title:'选中的记录 '+d.day,body:d.day+' 的内容'}));
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',route=>{
  const url=new URL(route.request().url()),params=url.searchParams;
  calls.push(url);
  if(pub){
   assert.equal(url.pathname,'/api/calendar');
   return route.fulfill({json:calendar});
  }
  const reading=readingFixture(url,'private',fixture);
  if(reading)return route.fulfill({json:reading});
  const days=calendar.days.filter(d=>d.day>=(params.get('from')||'')&&d.day<=(params.get('to')||end));
  const total=days.reduce((v,d)=>v+d.tokens,0);
  if(url.pathname==='/api/overview'){
   const fee={usdPico:String(1e12*days.length),cnyPico:String(7e12*days.length),pricedTokens:total-200*days.length,unpricedTokens:200*days.length,cnyTokens:total-200*days.length};
   return route.fulfill({json:{days,tokens:total,activeDays:days.length,tasks:7,projects:2,fee,hasRecords:days.length>0}});
  }
  if(url.pathname==='/api/usage'){
   const daily=days.map(d=>({day:d.day,tokens:d.tokens,...d.usage}));
   return route.fulfill({json:{daily,summary:{total,tasks:7},availableModels:[],projects:[],models:[],tasks:[],offset:0,nextOffset:null}});
  }
  return route.abort();
 });
 return {page,calls,base:'http://127.0.0.1:'+(pub?(process.env.PUBLIC_PORT||5174):(process.env.PRIVATE_PORT||5173))};
};
async function sparse(pub){
 const cal=dashboard(1,'2026-12-15');
 cal.days=cal.days.filter(d=>[1,3,5].some(n=>d.day===day(n)));
 const {page:p,base,calls}=await prepare(pub,cal);
 await p.goto(base+'/?date='+day(4));
 const chart=p.locator('.daily-timeline-scroll');
 await chart.waitFor();
 const cell=p.locator('.activity-cell[data-day="'+day(4)+'"]');
 await cell.waitFor();
 await cell.scrollIntoViewIfNeeded();
 const card=p.locator('.heatmap-card');
 const height=()=>card.evaluate(el=>el.offsetHeight);
 await p.mouse.move(1,1);
 const resting=await height();
 await cell.hover();
 await card.locator('.activity-hover-readout[data-active]').waitFor();
 assert.equal(await height(),resting,'Hover must not resize the calendar');
 assert.equal(await card.locator('.activity-heat-scroll').evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
 await p.mouse.move(1,1);
 assert.equal(await height(),resting);
 assert.deepEqual(await p.locator('.daily-timeline-day').evaluateAll(els=>els.map(e=>e.dataset.trendDay)),[1,3,5].map(day));
 for(const [key,n] of [['ArrowLeft',3],['ArrowRight',5],['Home',1],['End',5]]){
  if(key==='ArrowRight'){
   await p.locator('.activity-cell[data-day="'+day(4)+'"]').evaluate(el=>el.click());
   await p.waitForURL(u=>u.searchParams.get('date')===day(4));
  }
  await chart.focus();
  await p.keyboard.press(key);
  await p.waitForURL(u=>u.searchParams.get('date')===day(n));
  await p.locator('.chart-caption strong[aria-live="polite"]').filter({hasText:day(n)}).waitFor();
  const row=cal.days.find(d=>d.day===day(n));
  if(pub)await assertModelDay(p,row);
  else await p.getByRole('heading',{name:'选中的记录 '+row.day}).waitFor();
  assert.equal(await chart.evaluate(el=>el===document.activeElement),true,key+' keeps timeline focus');
  assert.equal(await chart.locator('[aria-pressed="true"]').getAttribute('data-trend-day'),row.day);
  if(key==='Home'||key==='End'){
   const url=p.url();
   await p.keyboard.press(key==='Home'?'ArrowLeft':'ArrowRight');
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.equal(p.url(),url,'Timeline stops at the first and last active day');
   assert.equal(await chart.evaluate(el=>el===document.activeElement),true);
  }
 }
 if(pub)assert.equal(calls.length,1,'Public navigation reuses the loaded day list');
 await p.close();
}

async function ranges(pub){
 for(const [preset,start,finish,count] of [
  ['7d','2027-01-26',end,7],['30d','2027-01-03',end,30],
  ['month',end,end,1],['custom',from,'2027-01-31',7]
 ]){
  const cal=dashboard(1,end);
  const {page:p,base,calls}=await prepare(pub,cal,preset==='7d'?{hasTouch:true}:{});
  const key='codex-journal:'+(pub?'public-usage-range':'private-usage-filters')+':v1';
  const saved={source:'all',project:'',model:'',offset:preset==='custom'?0:30,preset,
    from:preset==='30d'?'2027-01-02':preset==='month'?'2027-01-01':from,to:'2027-01-31'};
  await p.addInitScript(({key,saved})=>sessionStorage.setItem(key,JSON.stringify(saved)),{key,saved});
  await p.goto(base+'/');
  await p.locator('.daily-timeline-scroll').waitFor();
  await p.locator('.sidebar nav').getByRole('button',{name:'用量与费用',exact:true}).click();
  for(const date of [start,finish])await p.locator('.daily-records .open-report-day').filter({hasText:date}).waitFor();
  const table=p.locator('.usage-dashboard .usage-detail-panel tbody tr');
  assert.equal(await table.count(),count);
  await p.locator('.usage-kpis .usage-kpi:nth-child(2) strong').filter({hasText:'¥'+(7*count)+'.00'}).first().waitFor();
  if(!pub){
   const filtered=calls.filter(u=>['fee','report'].includes(u.searchParams.get('view')));
   assert.ok(filtered.some(u=>u.searchParams.get('view')==='report'));
   assert.ok(filtered.some(u=>u.searchParams.get('view')==='fee'));
   for(const u of filtered){
    assert.equal(u.searchParams.get('from'),start);
    assert.equal(u.searchParams.get('to'),finish);
    assert.equal(Number(u.searchParams.get('offset')),0);
   }
  }
  if(preset==='7d'){
   const plot=p.locator('.usage-trend-chart svg[role="slider"]').first();
   await plot.scrollIntoViewIfNeeded();await plot.focus();
   await p.keyboard.press('Home');
   for(let n=0;n<3;n++)await p.keyboard.press('ArrowRight');
   const position=()=>plot.getAttribute('aria-valuenow');
   assert.equal(await position(),'4');
   const caption=await plot.getAttribute('aria-valuetext');
   const box=await plot.boundingBox();
   await p.mouse.move(box.x+box.width-4,box.y+box.height/2);
   await p.waitForFunction(()=>document.querySelector('.usage-trend-chart svg').getAttribute('aria-valuenow')==='7');
   await p.mouse.move(1,1);
   assert.equal(await position(),'4');
   assert.equal(await plot.getAttribute('aria-valuetext'),caption);
   await p.keyboard.press('ArrowRight');
   assert.equal(await position(),'5');
   assert.ok((await plot.getAttribute('aria-valuetext')).includes(addDays(start,4)));
   await p.setViewportSize({width:390,height:844});
   await plot.scrollIntoViewIfNeeded();
   const mobile=await plot.boundingBox();
   await p.touchscreen.tap(mobile.x+mobile.width-8,mobile.y+mobile.height/2);
   await p.locator('.usage-dashboard[data-day="'+end+'"][aria-busy=false]').waitFor();
   if(pub)await p.locator('.usage-detail-title').filter({hasText:'模型用量占比'}).waitFor();
   else await p.locator('.usage-detail-tabs [aria-pressed=true]').filter({hasText:'模型用量占比'}).waitFor();
   assert.equal(await plot.count(),0,'Touch opens the selected date in one tap');
   await p.getByRole('button',{name:'返回趋势'}).tap();
   await plot.waitFor();
   await p.locator('.usage-detail-tabs[data-pill-ready] [aria-pressed=true]').filter({hasText:'每日记录'}).waitFor();
   await p.locator('.usage-trend-panel .sliding-track[data-pill-ready]').waitFor();
   assert.equal(await plot.getAttribute('aria-valuemax'),'7');
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   // A direct URL uses its own initial filter, regardless of the tab's saved dates.
   await p.goto(base+'/?page=usage');
   await p.getByRole('group',{name:'用量日期范围'}).locator('button[aria-pressed="true"]').filter({hasText:'全部时间'}).waitFor();
   for(const date of [cal.days[0].day,end])await p.locator('.daily-records .open-report-day').filter({hasText:date}).waitFor();
  }
  await p.close();
 }
}

try{
 for(const pub of [false,true]){
  await sparse(pub);await ranges(pub);
  console.log('PASS',pub?'public':'private','sparse day, keyboard and pointer, touch, fixed and rolling ranges, direct URL');
 }
 const {page,base}=await prepare(true,longDashboard(day(5)),{viewport:{width:390,height:844},hasTouch:true});
 await page.goto(base+'/?date='+day(5));
 await page.locator('.model-usage tfoot').waitFor();
 await page.getByRole('rowheader',{name:'vendor/Model-23-preview'}).waitFor();
 const wide=await page.locator('.model-usage').evaluate(e=>{
  e.scrollLeft=e.scrollWidth;
  return {moved:e.scrollLeft>0,pageFits:document.documentElement.scrollWidth<=innerWidth+1};
 });
 assert.deepEqual(wide,{moved:true,pageFits:true});
 assert.deepEqual(errors,[]);
 console.log('PASS independent model table scrolling');
}finally{await browser.close();}
