import {dashboard} from './public-usage-fixture.mjs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {calendar,readingFixture,today} from './browser-ui-fixtures.mjs';

const browser=await chromium.launch({channel:'msedge'});
const results=[];
try{
 for(const [kind,port] of [['private',5173],['public',5174]]){
  const context=await browser.newContext({timezoneId:'Asia/Shanghai',viewport:{width:2560,height:1600},
   extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'}});
  // Suppress unrelated idle prefetches. Explicit pointer navigation still works.
  await context.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true}}));
  const page=await context.newPage(),errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  const gate=Promise.withResolvers(),usageCalendar=dashboard(),api=[];
  let delay='';
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url());
   api.push(url.pathname);
   const day=url.searchParams.get('day');
   if(url.pathname==='/api/notes'&&day){
    requests.push(day);
    if(delay===day)await gate.promise;
   }
   const data=readingFixture(url,kind);
   await route.fulfill({json:data??(url.pathname==='/api/calendar'?usageCalendar:{days:calendar.days,tokens:1200,activeDays:5,tasks:3,projects:1,hasRecords:true})});
  });
  await page.goto('http://127.0.0.1:'+port+'/?date='+today,{waitUntil:'domcontentloaded'});
  await page.locator(kind==='public'?'.model-usage tfoot':'.note-title').waitFor();
  await page.locator('.activity-weeks [data-day="'+today+'"]').waitFor();
  const days=await page.locator('.activity-weeks [data-day]').evaluateAll((cells,day)=>cells.map(c=>c.dataset.day).filter(d=>d<day).sort().slice(-43),today);
  assert.ok(days.length>=40);
  assert.deepEqual(requests,kind==='private'?[today]:[]);
  requests.length=0;
  async function over(group,pointerType='mouse'){
   await page.evaluate(({group,pointerType})=>{
    for(const day of group)document.querySelector('.activity-weeks [data-day="'+day+'"]').dispatchEvent(
     new PointerEvent('pointerover',{bubbles:true,pointerType}));
   },{group,pointerType});
  }
  await over(days.slice(0,32));
  await page.waitForTimeout(280);
  const swept=requests.slice();
  requests.length=0;
  await over([days[32]]);
  await page.locator('.activity-weeks').dispatchEvent('pointerout',{pointerType:'mouse',relatedTarget:null});
  await page.waitForTimeout(200);
  const left=requests.slice();
  requests.length=0;
  await over([days[33]],'touch');
  await page.waitForTimeout(200);
  const touched=requests.slice();
  requests.length=0;
  delay=days[34];
  await over([delay]);
  await page.waitForTimeout(220);
  const beforeClick=requests.filter(d=>d===delay).length;
  await page.locator('.activity-weeks [data-day="'+delay+'"]').dispatchEvent('click');
  await page.waitForFunction(day=>new URL(location.href).searchParams.get('date')===day,delay);
  gate.resolve();
  await page.waitForTimeout(180);
  const afterClick=requests.filter(d=>d===delay).length;
  if(kind==='public'){
   await page.locator('[aria-label="'+delay+' 模型用量"] .model-usage tfoot').waitFor();
   assert.deepEqual(api,['/api/calendar'],'Public day navigation reuses the dashboard snapshot');
  }
  results.push({kind,sweep:swept.length,last:swept.at(-1)===days[31],leave:left.length,touch:touched.length,beforeClick,afterClick});
  console.log(JSON.stringify(results.at(-1)));
  assert.deepEqual(errors,[]);
  await context.close();
 }
}finally{await browser.close();}
for(const row of results)assert.deepEqual(row,row.kind==='public'?{kind:row.kind,sweep:0,last:false,leave:0,touch:0,beforeClick:0,afterClick:0}:{kind:row.kind,sweep:1,last:true,leave:0,touch:0,beforeClick:1,afterClick:1});
