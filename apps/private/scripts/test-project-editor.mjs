import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {dataset,readingFixture,today} from './browser-ui-fixtures.mjs';

const base='http://127.0.0.1:'+Number(process.env.PRIVATE_PORT||5173);
const browser=await chromium.launch({channel:'msedge'});
const checks={};
try{
 for(const [scenario,width] of [['profile',2560],['merge',2880],['merge-refresh',390],['merge-server',320],['mixed',390],['detail',320],['retry',320],['split-stale',390],['split-edited',320]]){
  const page=await browser.newPage({viewport:{width,height:width>1000?1600:844},timezoneId:'Asia/Shanghai',extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'}});
  page.setDefaultTimeout(3200);
  const failures=[];
  page.on('pageerror',err=>failures.push(err.message));
  const projects=structuredClone(dataset.projects),[source,target]=projects;
  const expected={name:source.name,description:source.description,pinned:!!source.pinned};
  const detail=Promise.withResolvers(),release=Promise.withResolvers(),started=Promise.withResolvers();
  const waitForWrite=async()=>{
   await Promise.race([started.promise,page.waitForTimeout(2000)]);
   assert.equal(writes.length,1,'a single project change should be in flight');
  };
  const writes=[];
  let reads=0,details=0;
  try{
   await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==='/api/data'){
     reads++;
     return route.fulfill({json:{projects,devices:[]}});
    }
    if(path==='/api/projects'){
     if(req.method()==='GET'){
      details++;
      if(scenario==='detail')await detail.promise;
      if(scenario==='retry'&&details===1)return route.fulfill({status:503,json:{error:'暂时缺少详情'}});
      if(scenario==='split-stale'&&details===2)return route.fulfill({json:{threads:[{thread:'t1',title:'仍在项目内'}],sources:[]}});
      return route.fulfill({json:{threads:[{thread:'t1',title:'任务示例'},{thread:'t2',title:'A'.repeat(300)}],sources:[{source_key:'s1',label:'来源示例'}]}});
     }
     const input=req.postDataJSON();writes.push(input);started.resolve();
     await release.promise;
     if(scenario==='profile'){
      source.description='其他设备刚更新的说明';
      if(writes.length===1)return route.fulfill({status:409,json:{error:'项目已有变化，请刷新并重新确认。'}});
     }
     if(scenario==='split-stale'&&writes.length===1)return route.fulfill({status:409,json:{error:'请重新核对选择'}});
     if(scenario==='merge-server')return route.fulfill({status:409,json:{error:'目标已经变化'}});
     if(input.action==='edit')Object.assign(source,{name:input.name,description:input.description,pinned:Number(input.pinned)});
     return route.fulfill({json:{projects}});
    }
    if(req.method()!=='GET')return route.abort();
    return route.fulfill({json:{days:[],notes:[],settings:{enabled:true}}});
   });
   await page.goto(base+'/?page=projects',{waitUntil:'networkidle'});
   await page.getByRole('button',{name:'整理项目',exact:true}).first().click();
   const sheet=page.getByRole('dialog',{name:'整理项目',exact:true});
   await sheet.waitFor();
   const name=sheet.getByRole('textbox',{name:'项目名称',exact:true}),description=sheet.getByRole('textbox',{name:'一句说明'});
   const save=sheet.getByRole('button',{name:'保存名称与说明'});
   const split=sheet.getByRole('textbox',{name:'新项目名称'});
   const select=sheet.getByRole('combobox',{name:'合并目标'});
   if(scenario==='detail'){
    await name.fill('加载时的新名称');
    await save.click();
    await Promise.race([started.promise,page.waitForTimeout(700)]);
    checks.duringDetail=writes.length===1;
    release.resolve();detail.resolve();
    continue;
   }
   if(scenario==='retry'){
    await name.fill('保留资料');
    await sheet.getByRole('button',{name:'重新加载任务'}).click();
    await sheet.getByText('来源示例').waitFor();
    checks.retry=details===2&&await name.inputValue()==='保留资料'&&!await sheet.getByRole('alert').count();
    continue;
   }
   await sheet.getByText('来源示例').waitFor();
   if(scenario.startsWith('split-')){
    await split.fill('拆分后保留');
    if(scenario==='split-edited')await name.fill('原项目新名称');
    await sheet.getByRole('checkbox',{name:'任务示例'}).click();
    if(scenario==='split-stale')await sheet.getByRole('checkbox',{name:/^AAAA/}).click();
    await sheet.getByRole('button',{name:/拆分 [12] 个任务/}).click();
    await waitForWrite();
    release.resolve();
    if(scenario==='split-stale'){
     await sheet.getByText('仍在项目内').waitFor();
     checks.freshDetail=details===2&&await sheet.getByRole('checkbox',{name:'仍在项目内'}).isChecked()&&await split.inputValue()==='拆分后保留';
     await sheet.getByRole('button',{name:'拆分 1 个任务'}).click();
     await sheet.waitFor({state:'hidden'});
     checks.freshSplit=writes.length===2&&writes[1].threads.join(',')==='t1';
    }else{
     await sheet.getByText('已将所选任务拆分到新项目').waitFor();
     checks.afterSplit=await name.inputValue()==='原项目新名称'&&await split.inputValue()===''&&!await sheet.getByRole('checkbox',{name:'任务示例'}).count();
    }
    continue;
   }
   checks[scenario+'-fits-'+width]=await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.querySelector('.split-tasks').clientHeight>0);
   if(scenario.startsWith('merge')){
    const label=target.name;
    await select.click();
    await page.getByRole('option',{name:label}).click();
    await sheet.getByRole('button',{name:'合并项目',exact:true}).click();
    const confirm=page.getByRole('alertdialog');
    const submit=confirm.getByRole('button',{name:'确认合并',exact:true});
    if(scenario==='merge-refresh'){
     target.name='完全不同的新名称';
     const before=reads;
     await page.evaluate(()=>window.dispatchEvent(new Event('online')));
     await page.waitForFunction(text=>document.body.textContent.includes(text),target.name);
     checks.unchanged=reads===before+1&&(await confirm.innerText()).includes(label)&&await submit.isDisabled()&&!writes.length;
    }else{
     await submit.click();await waitForWrite();
     checks[scenario+'-guard']=writes[0]?.targetName===label&&writes[0]?.expected?.name===source.name;
     checks[scenario+'-locked']=await name.isDisabled()&&await select.isDisabled();
     release.resolve();
     if(scenario==='merge-server'){
      const err=sheet.getByRole('alert');await err.waitFor();
      await page.waitForTimeout(180);
      checks.conflictVisible=await err.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;});
     }else await sheet.waitFor({state:'hidden'});
    }
    continue;
   }
   await name.fill('编辑后的名称');
   if(scenario==='mixed'){
    await split.fill('保留拆分输入');
    await sheet.getByRole('checkbox',{name:'任务示例',exact:true}).click();
   }
   await save.click();await waitForWrite();
   checks[scenario+'-locked']=await name.isDisabled()&&await description.isDisabled()&&await select.isDisabled()&&await split.isDisabled();
   assert.deepEqual(writes[0]?.expected,expected);
   checks[scenario+'-expected']=true;
   release.resolve();
   if(scenario==='profile'){
    await sheet.getByRole('alert').waitFor();
    checks.retained=(await name.inputValue())==='编辑后的名称';
    const useCurrent=sheet.getByRole('button',{name:'核对并保留我的修改'});
    await useCurrent.click();
    checks.rebased=(await name.inputValue())==='编辑后的名称'&&(await description.inputValue())===source.description;
    await save.click();
    await sheet.waitFor({state:'hidden'});
    checks.reviewed=writes.length===2&&writes[1].expected?.description==='其他设备刚更新的说明';
   }else{
    await page.waitForTimeout(380);
    checks.mixed=await sheet.isVisible()&&await split.inputValue()==='保留拆分输入'&&await sheet.getByRole('checkbox',{name:'任务示例',exact:true}).isChecked();
    if(checks.mixed){
     await sheet.getByRole('button',{name:'拆分 1 个任务'}).click();
     await sheet.waitFor({state:'hidden'});
     checks.splitGuard=writes[1]?.expected?.name==='编辑后的名称';
    }
   }
  }catch(error){failures.push(error.message.split('\n').slice(0,5).join(' '));}
  finally{
   release.resolve();detail.resolve();
   await page.close();
   if(failures.length)checks[scenario+'-errors']=failures;
  }
 }
 // React keeps this panel mounted while the user opens a project on home.
 const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Hong_Kong'});
 page.setDefaultTimeout(5000);
 const list=Array.from({length:75},(_,i)=>({...dataset.projects[0],name:'筛选测试 '+i,id:'entry-'+i,total:(i+1)*1024}));
 const data={...structuredClone(dataset),projects:[...list,...dataset.projects]};
 await page.route('**/api/**',r=>{
  const u=new URL(r.request().url());
  const res=u.pathname==='/api/data'?data:readingFixture(u,'private',data);
  return r.fulfill({json:res??{days:[{day:today,tokens:12}],hasRecords:true,activeDays:1,tasks:1,projects:1,tokens:12}});
 });
 await page.goto(base+'/?page=projects');
 const search=page.getByRole('searchbox',{name:'搜索项目'});
 await page.locator('.catalog-title').first().waitFor();
 await search.fill('筛选测试');
 await page.getByLabel('项目排序').click();
 await page.getByRole('option',{name:'累计用量',exact:true}).click();
 const region=page.getByRole('region',{name:'项目列表'});
 await region.locator('.catalog-title').first().waitFor();
 assert.equal(await region.locator('.catalog-title').count(),75);
 assert.equal(await region.locator('.catalog-title').first().innerText(),'筛选测试 74');
 await region.locator('.catalog-title').nth(55).scrollIntoViewIfNeeded();
 const top=await region.evaluate(el=>el.scrollTop);
 assert.ok(top>0);
 await region.locator('.catalog-title').nth(55).click();
 await page.locator('.note-title').waitFor();
 await page.locator('.sidebar nav').getByRole('button',{name:'项目总览'}).click();
 await region.waitFor();
 assert.equal(await search.inputValue(),'筛选测试');
 assert.equal(await region.locator('.catalog-title').first().innerText(),'筛选测试 74');
 assert.ok(Math.abs(await region.evaluate(el=>el.scrollTop)-top)<=1);
 checks.searchAndScroll=true;
 await page.close();
 console.log(JSON.stringify(checks));
 assert.ok(Object.values(checks).every(v=>v===true),'all editor interactions should be protected');
}finally{await browser.close();}
