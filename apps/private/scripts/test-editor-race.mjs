import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dataset, readingFixture, today} from './browser-ui-fixtures.mjs';
import {addDays} from '../lib/journal.ts';

const browser=await chromium.launch({channel:'msedge'});
const yesterday=addDays(today,-1);
const failures=[];
try {
 for(const scenario of ['history','away','typing','other','storage','quota','offline','mismatch']){
  const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'});
  page.setDefaultTimeout(4500);
  const start=Promise.withResolvers(),finish=Promise.withResolvers();
  try {
   const data=structuredClone(dataset);
   const note=data.notes.find(n=>n.day===today);
   Object.assign(note,{title:'提交前版本',body:'原文保留在历史中',version:3,history:[],source:'manual',at:today+'T02:00:00Z'});
   data.notes=data.notes.filter(n=>n.day!==yesterday);
   data.notes.push({...note,day:yesterday,title:'另一日的内容'});
   const saves=[];
   const versions=[];
   await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='POST'){
     const submitted=req.postDataJSON();
     saves.push(submitted);
     if(saves.length===1){start.resolve();await finish.promise;}
     if(scenario==='offline'&&saves.length===1)return route.abort('internetdisconnected');
     if(scenario==='mismatch'&&saves.length===1)return route.fulfill({json:{note:{...note,version:4}}});
     const current=data.notes.find(n=>n.day===submitted.day);
     if(current.version!==submitted.version)return route.fulfill({status:409,json:{error:'测试冲突，请刷新'}});
     const {title,body,version,source,at}=current;
     current.history.push({title,body,version,source,at});
     Object.assign(current,{title:submitted.title,body:submitted.body,version:version+1});
     return route.fulfill({json:{note:current}});
    }
    if(url.searchParams.get('view')==='versions')versions.push(url.searchParams.get('day'));
    const reading=readingFixture(url,'private',data);
    return route.fulfill({json:reading??{tokens:1,tasks:1,projects:1,activeDays:1,days:[],hasRecords:true,fee:{usdPico:'0',cnyPico:'0',unpricedTokens:0,cnyTokens:0,pricedTokens:0}}});
   });
   if(scenario==='quota')await page.addInitScript(()=>{
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
     if(key.includes('private-draft:'))throw new DOMException('full','QuotaExceededError');
     return write.call(this,key,value);
    };
   });
   if(scenario==='storage')await page.addInitScript(()=>{
    const remove=Storage.prototype.removeItem;
    Storage.prototype.removeItem=function(key){
     if(key.includes('private-draft:'))throw new Error('removal unavailable');
     return remove.call(this,key);
    };
   });
   await page.goto('http://127.0.0.1:'+(process.env.PRIVATE_PORT||5173)+'/?date='+today,{waitUntil:'networkidle',timeout:12000});
   const button=name=>page.getByRole('button',{name,exact:true}).first();
   const title=page.getByLabel('日记标题',{exact:true});
   const previous=async()=>{await button('阅读前一天').click();await page.getByRole('heading',{name:'另一日的内容'}).waitFor();};
   const next=async()=>{await button('阅读后一天').click();await page.waitForURL(u=>u.searchParams.get('date')===today);};
   if(scenario==='history'){
    await button('历史').click();
    await page.getByText('还没有历史版本。').waitFor();
    await button('关闭历史').click();
   }
   await button('编辑').focus();
   await page.keyboard.press('Enter');
   await page.locator('input[aria-label="日记标题"]:focus').waitFor();
   await button('保留草稿并关闭').click();
   assert.equal(await button('编辑').evaluate(el=>el===document.activeElement),true);
   await button('编辑').click();
   await title.fill('已提交的新版本');
   if(scenario==='quota'){
    await page.getByText(/浏览器未能暂存草稿/).waitFor();
    await button('保留草稿并关闭').click();
    await button('恢复草稿').click();
    assert.equal(await title.inputValue(),'已提交的新版本');
   }
   await button('保存日记').click();
   await start.promise;
   if(scenario==='typing')await title.fill('请求期间又写了一句');
   if(['away','typing','other'].includes(scenario))await previous();
   if(scenario==='other'){
    await button('编辑').click();
    await title.fill('另一天的未保存草稿');
   }
   finish.resolve();
   if(scenario==='offline'||scenario==='mismatch'){
    await page.getByText(scenario==='offline'?/未能确认保存结果/:/手记保存结果无效/).first().waitFor();
    assert.equal(await title.inputValue(),'已提交的新版本');
    assert.equal(await page.getByText('私人手记已保存').count(),0);
    await button('保存日记').click();
   }
   await page.getByText('私人手记已保存',{exact:true}).first().waitFor();
   if(scenario==='other'){
    assert.equal(await title.inputValue(),'另一天的未保存草稿');
    await button('保留草稿并关闭').click();
   }
   if(['away','typing','other'].includes(scenario))await next();
   if(scenario==='typing'){
    await title.waitFor();
    assert.equal(await title.inputValue(),'请求期间又写了一句');
    const saved=page.waitForResponse(r=>r.url().includes('/api/notes')&&r.request().method()==='POST');
    await button('保存日记').click();
    await saved;
    assert.equal(saves.at(-1).version,4,'Continue writing from the version just saved');
    await page.getByRole('heading',{name:'请求期间又写了一句'}).waitFor();
   }else{
    await page.getByRole('heading',{name:'已提交的新版本'}).waitFor();
    if(scenario==='storage'){
     assert.equal(await button('恢复草稿').count(),0,'Removed drafts cannot reappear in memory');
     await page.reload({waitUntil:'networkidle'});
     await button('编辑').waitFor();
    }
    if(scenario==='history'){
     await button('历史').click();
     await page.locator('.history-list').getByText('提交前版本',{exact:false}).waitFor();
     assert.equal(versions.length,1,'Use the history provided by the save');
    }
   }
   console.log('PASS',scenario);
  }catch(e){
   failures.push(scenario);
   console.error('FAIL',scenario,e.message.slice(0,240));
  }finally{finish.resolve();await page.close();}
 }
}finally{await browser.close();}
assert.deepEqual(failures,[]);
