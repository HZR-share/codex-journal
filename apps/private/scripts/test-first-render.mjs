import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {readingFixture,calendar,today} from './browser-ui-fixtures.mjs';
import {dashboard} from './public-usage-fixture.mjs';

const browser=await chromium.launch({channel:'msedge'});
try {
 for(const [kind,port] of [['private',process.env.PRIVATE_PORT||5173],['public',process.env.PUBLIC_PORT||5174]]) {
  const context=await browser.newContext({timezoneId:'Asia/Shanghai',viewport:{width:2560,height:1600}});
  await context.setExtraHTTPHeaders({ 'x-journal-ssr-hydrate': '0' });
  if(kind==='public')await context.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true}}));
  const page=await context.newPage(), errors=[], requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  const notesGate=Promise.withResolvers(), statsGate=Promise.withResolvers();
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   requests.push(path+url.search);
   const headers={'Cache-Control':'no-store'};
   if(path==='/api/data'||path==='/api/notes'){
    await notesGate.promise;
    return route.fulfill({headers,json:readingFixture(url,kind)});
   }
   await statsGate.promise;
   return route.fulfill({headers,json:path==='/api/calendar'?dashboard():{tokens:12500,days:calendar.days,activeDays:1,tasks:1,projects:1,hasRecords:true,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:1,cnyTokens:0}}});
  });
  await page.goto('http://127.0.0.1:'+port+'/?date='+today,{waitUntil:'domcontentloaded'});
  const geometry=async()=>{
   for(const [width,height] of [[2560,1600],[2880,1800]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1&&document.documentElement.scrollWidth<=innerWidth+1));
   }
  };
  for(const selector of ['.overview-summary','.heatmap-card','.daily-trend-card','.note-panel','.pending-week',kind==='public'?'.model-usage':'.note-loading']){
   assert.ok(await page.locator(selector).first().isVisible(),kind+' '+selector);
  }
  assert.doesNotMatch((await page.locator('body').innerText()).split('\n').filter(line=>!['正在加载记录','正在加载手记','正在加载用量…'].includes(line)).join('\n'),/正在加载|正在更新|正在绘制|正在打开/);
  await geometry();
  if(kind==='public'){
   notesGate.resolve();
   assert.equal(await page.locator('.note-title').count(),0);
   assert.equal(await page.locator('.overview-stat .stat-value').first().innerText(),'—');
   statsGate.resolve();
  }else{
   statsGate.resolve();
   await page.waitForFunction(()=>document.querySelector('.overview-stat .stat-value')?.textContent!=='—');
   assert.ok(await page.locator('.note-loading').isVisible());
   notesGate.resolve();
  }
  await page.locator(kind==='private'?'.note-title':'.model-usage tbody tr').first().waitFor();
  await page.locator('.activity-cell').first().waitFor();
  await geometry();
  if(kind==='public')await page.waitForTimeout(3800); // Let the idle prefetch deadline pass in data saver mode.
  await page.locator('.activity-cell[tabindex="0"]').focus();
  await page.keyboard.press('ArrowUp');
  const focused=page.locator('.activity-cell:focus-visible');
  const label=await focused.getAttribute('aria-label');
  assert.equal(await focused.getAttribute('title'),label);
  const focusLabel=page.locator('.activity-focus-label');
  assert.ok(await focusLabel.isVisible());
  assert.equal(await focusLabel.innerText(),label);
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests.sort(),kind==='private'?['/api/data?scope=home','/api/notes?day='+today,'/api/overview?source=all']:['/api/calendar?view=dashboard']);
  const timeline=page.locator('.daily-timeline-scroll');
  const result=await timeline.evaluate(async el=>{
   const wheel=deltaY=>el.dispatchEvent(new WheelEvent('wheel',{deltaY,cancelable:true}));
   const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
   // Finish font layout and the preceding viewport resize before timing the glide.
   await document.fonts.ready;
   await frame();await frame();
   const step=el.querySelector('[data-trend-day]').getBoundingClientRect().width;
   const start=el.scrollLeft;
   wheel(-100);
   const immediate=el.scrollLeft;
   const samples=new Set();
   for(let i=0;i<4;i++){await frame();samples.add(el.scrollLeft);}
   wheel(-100);
   await new Promise(resolve=>setTimeout(resolve,360));
   const end=el.scrollLeft;
   wheel(-100);
   await frame();await frame();
   const turn=el.scrollLeft;
   wheel(100);
   await frame();await frame();
   const back=el.scrollLeft;
   wheel(-5);
   return {start,step,immediate,samples:samples.size,end,turn,back,fine:back-el.scrollLeft};
  });
  console.log(kind,result);
  assert.equal(result.start,result.immediate);
  assert.ok(result.samples>1);
  const distance=2*Math.max(1,Math.round(100/result.step))*result.step;
  assert.ok(Math.abs(result.start-result.end-distance)<=1,JSON.stringify({distance,...result}));
  assert.ok(result.turn<result.end && result.back>result.turn);
  assert.equal(result.fine,5);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await timeline.evaluate(el=>{
   const start=el.scrollLeft;
   el.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,cancelable:true}));
   return start-el.scrollLeft;
  }),100);
  assert.deepEqual(errors,[]);
  await context.close();
  console.log(kind+' passed immediate layout, independent responses and both desktop sizes');
 }
}finally{await browser.close();}
