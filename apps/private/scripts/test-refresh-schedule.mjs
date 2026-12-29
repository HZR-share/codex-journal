import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dashboard} from './public-usage-fixture.mjs';
import {readingFixture,today} from './browser-ui-fixtures.mjs';

const browser=await chromium.launch({channel:'msedge'});
try{
 for(const [kind,port] of [['private',process.env.PRIVATE_PORT||5173],['public',process.env.PUBLIC_PORT||5174]]){
  const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'});
  let calls=0;
  const counted=kind==='private'?'/api/data':'/api/calendar';
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url());
   if(url.pathname===counted)calls++;
   return route.fulfill({json:readingFixture(url,kind)??(url.pathname==='/api/calendar'?dashboard():
    {tokens:1,activeDays:1,tasks:1,projects:1,hasRecords:true,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,cnyTokens:0,unpricedTokens:1}})});
  });
  await page.clock.install({time:new Date(today+'T10:00:00+08:00')});
  await page.goto('http://127.0.0.1:'+port+'/',{waitUntil:'networkidle'});
  await page.locator(kind==='private'?'.note-title':'.model-usage tfoot').waitFor();
  const settled=async expected=>{
   await page.waitForTimeout(220);
   assert.equal(calls,expected,kind+' refresh count');
  };
  const visible=state=>page.evaluate(value=>{
   Object.defineProperty(document,'visibilityState',{configurable:true,value});
   document.dispatchEvent(new Event('visibilitychange'));
  },state);
  await settled(1);
  await page.clock.fastForward(52000);
  await page.getByRole('button',{name:'刷新数据'}).first().click();
  await settled(2);
  await visible('hidden');await visible('visible');
  await page.clock.fastForward(10000);
  await settled(2);
  await page.clock.fastForward(51000);
  await settled(3);
  await visible('hidden');
  await page.clock.fastForward(65000);
  await settled(3);
  await visible('visible');await visible('visible');
  await settled(4);
  await page.context().setOffline(true);
  await page.clock.fastForward(65000);
  await settled(4);
  await page.context().setOffline(false);
  await settled(5);
  // An immediate reconnect and a hidden reconnect must bypass the cooldown.
  await page.context().setOffline(true);
  await page.getByText('已离线 · 恢复后自动更新').waitFor();
  await page.context().setOffline(false);
  await settled(6);
  await visible('hidden');
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await settled(6);
  await visible('visible');await visible('visible');
  await settled(7);
  await page.close();
  console.log('PASS',kind,'manual refresh resets timer, hidden/offline tabs pause, visibility and reconnect resume once');
 }
}finally{await browser.close();}
