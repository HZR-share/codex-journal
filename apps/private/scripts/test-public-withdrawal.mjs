import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dashboard,assertModelDay} from './public-usage-fixture.mjs';
import {today} from './browser-ui-fixtures.mjs';
import {addDays} from '../lib/journal.ts';

const browser=await chromium.launch({channel:'msedge'});
try{
 const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:1440,height:900},timezoneId:'Asia/Hong_Kong'});
 page.setDefaultTimeout(5000);
 let calls=0,fail=true,snapshot=dashboard();
 const selected=addDays(today,-1);
 await page.route('**/api/**',r=>{
  calls++;
  assert.equal(new URL(r.request().url()).pathname,'/api/calendar');
  return fail?r.fulfill({status:503,json:{error:'internal sentinel'}}):r.fulfill({json:snapshot});
 });
 await page.goto('http://127.0.0.1:'+(process.env.PUBLIC_PORT||5174)+'/?date='+today);
 await page.getByText('用量暂不可用').waitFor();
 fail=false;
 await page.getByRole('button',{name:'重试'}).click();
 await assertModelDay(page,snapshot.days.at(-1));
 await page.locator('[data-day="'+selected+'"]').click();
 await assertModelDay(page,snapshot.days.at(-2));
 assert.equal(calls,2);
 const refresh=async()=>{
  await page.getByRole('button',{name:'刷新数据'}).first().click();
  await page.waitForFunction(()=>!document.querySelector('button[aria-label="刷新数据"]')?.disabled);
 };
 fail=true;await refresh();
 await page.getByText('更新失败 · 显示上次数据').first().waitFor();
 await assertModelDay(page,snapshot.days.at(-2));
 fail=false;snapshot=dashboard(2);await refresh();
 await assertModelDay(page,snapshot.days.at(-2));
 delete snapshot.days.at(-2).models;
 await refresh();await page.getByText(/模型明细待同步/).waitFor();
 snapshot.days.splice(-2,1,{day:selected,tokens:0});
 await refresh();await page.getByText('当天用量为 0 Token').waitFor();
 assert.equal(await page.locator('.chart-caption strong').textContent(),selected+' · 0 Token');
 assert.match(await page.locator('[data-day="'+selected+'"]').getAttribute('aria-label'),/0 Token/);
 snapshot.days.splice(-2,1);
 await refresh();await page.getByText('当天暂无数据').waitFor();
 assert.equal(await page.locator('.chart-caption strong').textContent(),selected+' · 暂无记录');
 assert.equal(new URL(page.url()).searchParams.get('date'),selected);
 assert.doesNotMatch(await page.locator('body').innerText(),/internal sentinel|每日手记/);
 assert.equal(await page.locator('.model-usage tbody').count(),0);
 assert.equal(await page.evaluate(d=>JSON.stringify(sessionStorage).includes(d),selected),false);
 console.log('PASS public failure, retry, same-date update, pending detail, explicit zero and removed date');
}finally{await browser.close()}
