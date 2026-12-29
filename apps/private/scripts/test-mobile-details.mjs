import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {dashboard} from './public-usage-fixture.mjs';
import {readingFixture,today} from './browser-ui-fixtures.mjs';

const browser=await chromium.launch({channel:'msedge'});
try{
 for(const [kind,port] of [['private',process.env.PRIVATE_PORT||5173],['public',process.env.PUBLIC_PORT||5174]]){
  for (const [width,height] of [[390,844],[720,450],[1126,889],[1440,900],[2560,1600],[2880,1800]]) {
   const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width,height},hasTouch:true,reducedMotion:'reduce'});
   page.setDefaultTimeout(5000);
   let n=0;
   await page.route('**/api/**',route=>{
    n++;const url=new URL(route.request().url());
    return route.fulfill({json:readingFixture(url,kind)??(url.pathname==='/api/calendar'?dashboard():
     {days:dashboard().days,tokens:1,activeDays:1,tasks:1,projects:1,hasRecords:true,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,cnyTokens:0,unpricedTokens:1}})});
   });
   await page.goto('http://127.0.0.1:'+port+'/?date='+today,{waitUntil:'networkidle'});
   await page.locator(kind==='private'?'.note-title':'.model-usage tfoot').waitFor();
   const info=await page.evaluate(()=>{
    const rect=sel=>document.querySelector(sel).getBoundingClientRect();
    return {gap:rect('.note-panel').top-rect('.heatmap-card').bottom,trend:rect('.daily-trend-card').height,link:rect('.mobile-reading-link,.mobile-reading-entry,.day-detail-link').height};
   });
   console.log(kind,width,info);
   const startCount=n;
   {
    const link=page.locator('.day-detail-link button'); const start=n;
    if(width>1000)assert.ok(!await link.isVisible());
    else {
      assert.equal(await link.count(),1);
      for(const mode of ['tap','enter']){
       if(mode==='tap')await link.tap();else await link.press('Enter');
       assert.ok(await page.locator('.note-panel:focus').isVisible());
       const box=await page.locator('.note-panel').boundingBox();
       assert.ok(box.y<height && box.y+box.height>0);
       assert.equal(n,start);
      }
    }
   }
   if(kind==='private'){
    const card=page.locator('.daily-models');
    await card.locator('tbody tr').first().waitFor();
    const layout=await page.evaluate(()=>{
     const box=selector=>document.querySelector(selector).getBoundingClientRect();
     const note=box('.note-panel'),models=box('.daily-models'),chart=box('.daily-trend-card');
     return {
      gaps:[note.left-chart.right,models.left-note.right],
      tops:[chart.top,note.top,models.top],bottoms:[chart.bottom,note.bottom,models.bottom],
      stacked:chart.top>note.bottom && models.top>chart.bottom,
      height:models.height,scroll:document.querySelector('main').scrollHeight,
     };
    });
    if(width>=1100){
     for(const edges of [layout.tops,layout.bottoms])assert.ok(Math.max(...edges)-Math.min(...edges)<1,JSON.stringify(layout));
     assert.ok(layout.gaps.every(gap=>gap>=10) && layout.height>=335,JSON.stringify(layout));
     if(width>=2560)assert.ok(layout.scroll<=height+1,JSON.stringify(layout));
    }else assert.ok(layout.stacked,JSON.stringify(layout));
    assert.equal(await page.locator('.daily-toolbar time').getAttribute('datetime'),today);
    assert.equal(await card.locator('tbody tr').count(),2);
    assert.equal(await card.locator('tbody tr').last().locator('td').last().innerText(),'—');
    assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await page.evaluate(()=>document.querySelector('.activity-legend').getBoundingClientRect().bottom<=document.querySelector('.heatmap-card').getBoundingClientRect().bottom+1));
    await page.getByRole('button',{name:'阅读前一天'}).click();
    const prev=dashboard().days.at(-2);
    await page.waitForFunction(d=>document.querySelector('.daily-toolbar time')?.dateTime===d && document.querySelector('.daily-models .model-count')?.dataset.day===d,prev.day);
    assert.ok((await card.innerText()).includes((prev.tokens-200).toLocaleString('zh-CN')));
   }
   if(kind==='public'){
    await page.getByRole('button',{name:'用量构成'}).click();
    await page.locator('.day-amounts').waitFor();
    const text=await page.locator('.day-usage').innerText();
    assert.match(text,/预估费用/);assert.match(text,/¥7\.00/);assert.doesNotMatch(text,/（人民币）|USD|其中推理/);assert.match(text,/其中缓存/);
    await page.getByRole('button',{name:'分模型',exact:true}).click();
    await page.locator('.model-usage tfoot').waitFor();
    assert.equal(n,startCount);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   }
   await page.close();
  }
 }
}finally{await browser.close()}
