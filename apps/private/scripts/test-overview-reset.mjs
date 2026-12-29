import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

// Run against a seeded local D1 with fresh FX. Keep real SSR enabled.
const browser=await chromium.launch({channel:'msedge'});
try {
 const page=await browser.newPage({viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'});
 const requests=[],errors=[];
 const gate=Promise.withResolvers();
 page.on('pageerror',e=>errors.push(e.message));
 const base='http://127.0.0.1:'+(process.env.PRIVATE_PORT||5173);
 const sample=await (await page.request.get(base+'/api/overview?source=all')).json();
 assert.ok(sample.tokens>0);
 await page.route('**/api/overview?*',async route=>{
  const q=new URL(route.request().url()).searchParams;
  const source=q.get('source');
  requests.push(source);
  if(source==='all')await gate.promise;
  return route.fulfill({json:{...sample,tokens:source==='all'?987654:12345}});
 });
 await page.goto(base,{waitUntil:'networkidle'});
 const stat=page.locator('.overview-stat .stat-value').first();
 const initial=await stat.innerText();
 assert.notEqual(initial,'—');
 assert.deepEqual(requests,[],'fresh SSR is consumed exactly once');
 await page.getByLabel('筛选来源').click();
 await page.getByRole('option',{name:'Antigravity',exact:true}).click();
 const changed=old=>page.waitForFunction(prev=>{
  const value=document.querySelector('.overview-stat .stat-value')?.textContent;
  return value && value!=='—' && value!==prev;
 },old,{timeout:3500});
 await changed(initial);
 const filtered=await stat.innerText();
 await page.getByRole('button',{name:'重置筛选',exact:true}).click();
 assert.equal(await stat.innerText(),initial,'restore the correct default totals while refreshing');
 gate.resolve();
 await changed(initial);
 assert.notEqual(await stat.innerText(),filtered);
 const refreshed=await stat.innerText();
 const nav=page.locator('.sidebar nav');
 await nav.getByRole('button',{name:'项目总览'}).click();
 await page.locator('.catalog-table').first().waitFor();
 await nav.getByRole('button',{name:'探索总览'}).click();
 assert.equal(await stat.innerText(),refreshed);
 assert.deepEqual(requests,['antigravity','all']);
 assert.deepEqual(errors,[]);
 console.log('PASS: SSR reset restores default totals, revalidates and retains the latest selection on panel return');
}finally{await browser.close();}
