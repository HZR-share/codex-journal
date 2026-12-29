import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dataset} from './browser-ui-fixtures.mjs';

const browser=await chromium.launch({channel:'msedge'});
try {
 const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'});
 page.setDefaultTimeout(6000);
 const held=Promise.withResolvers(),sending=Promise.withResolvers(),writes=[];
 let enabled=false,reads=0;
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.pathname==='/api/data')return route.fulfill({json:dataset});
  assert.equal(url.pathname,'/api/publications');
  let result;
  if(req.method()==='POST'){
   const update=req.postDataJSON();
   writes.push(update);
   if(update.action==='settings')enabled=update.enabled;
   if(writes.length===6)return route.fulfill({status:503,json:{error:'lost confirmation'}});
   if(writes.length===1){
    sending.resolve();
    await held.promise;
    result='published';
   }else if(writes.length===2)result='unchanged';
   else if(writes.length===3)return route.fulfill({status:503,json:{error:'internal text'}});
   else if(writes.length===4)result='retry';
   else result=enabled?'published':'disabled';
  }else if(++reads===1)return route.fulfill({status:503,json:{error:'internal text'}});
  return route.fulfill({json:{settings:{enabled,url:''},result,publication: {status:'retry',version:2}}});
 });
 await page.goto('http://127.0.0.1:'+(process.env.PRIVATE_PORT||5173)+'/?page=public');
 await page.getByRole('heading',{level:1,name:'设置'}).waitFor();
 await page.waitForURL(u=>u.searchParams.get('page')==='settings');
 assert.equal(await page.locator('nav').getByRole('button',{name:'公开用量'}).count(),0);
 const button=name=>page.getByRole('button',{name,exact:true});
 await page.getByText('读取同步设置失败。',{exact:false}).first().waitFor();
 await button('重试').click();
 const send=button('立即同步');
 await send.waitFor();
 assert.equal(await send.isDisabled(),true);
 assert.deepEqual(writes,[]);
 await button('开启自动同步').click();
 await sending.promise;
 assert.equal(await send.isDisabled(),true);
 await send.evaluate(b=>b.click());
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await page.waitForTimeout(200);
 assert.equal(reads,2);
 assert.equal(writes.length,1);
 held.resolve();
 await page.getByText('公开用量已同步。',{exact:true}).waitFor();
 await send.click();
 await page.getByText('用量没有变化，无需更新。',{exact:true}).waitFor();
 await send.click();
 await page.getByText(/未收到同步确认/).first().waitFor();
 await button('重试').click();
 await page.getByText(/公开用量同步失败/).first().waitFor();
 await button('重试').click();
 await page.getByText('公开用量已同步。',{exact:true}).waitFor();
 await button('暂停自动同步').click();
 await button('开启自动同步').waitFor();
 assert.equal(await send.isDisabled(),true);
 assert.deepEqual(writes.map(r=>r.action),['settings','process','process','process','process','settings']);
 assert.equal(reads,3);
 assert.doesNotMatch(await page.locator('main').innerText(),/internal text/);
 console.log('PASS setting read retry, disabled send, delayed receipt, reconnect, double-click, unchanged, network retry and re-pause');
}finally{await browser.close()}
