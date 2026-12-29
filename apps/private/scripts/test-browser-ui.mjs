import {longDashboard} from './public-usage-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {dataset as seed,calendar,readingFixture,today} from './browser-ui-fixtures.mjs';
// A temporary package root is supported for running QA while dependencies install.
const require=createRequire(path.resolve(process.env.JOURNAL_QA_PACKAGES||'.','package.json'));
const {chromium}=require('playwright-core');
const {AxeBuilder}=require('@axe-core/playwright');
const out=path.resolve('outputs/ui-qa');fs.mkdirSync(out,{recursive:true});
const urls=[process.env.JOURNAL_QA_PERSONAL_URL||'http://127.0.0.1:5173',process.env.JOURNAL_QA_PUBLIC_URL||'http://127.0.0.1:5174'];
for(const url of urls)assert.ok(['127.0.0.1','localhost'].includes(new URL(url).hostname),'QA is restricted to loopback; all API traffic is mocked');
const browser=await chromium.launch({headless:true,...(process.env.JOURNAL_QA_BROWSER?{executablePath:process.env.JOURNAL_QA_BROWSER}:{channel:'msedge'})});
const report=[];
async function waitFor(check,message){let ok=false;for(let i=0;i<50;i++){if(await check()){ok=true;break;}await new Promise(r=>setTimeout(r,100));}assert.ok(ok,message);}
try{
 for(const [site,url] of urls.entries()){
  if(process.env.JOURNAL_QA_PUBLIC_ONLY&&site===0)continue;
  const data=structuredClone(seed),usageCalendar=longDashboard();const privacySentinels=['PRIVATE_TASK_SENTINEL_84','PRIVATE_THREAD_SENTINEL_84','PRIVATE_MODEL_SENTINEL_84','PRIVATE_ID_SENTINEL_84','PRIVATE_DEVICE_SENTINEL_84','/private/SENTINEL_84','PRIVATE_RAW_NOTE_SENTINEL_84','PRIVATE_CREDENTIAL_SENTINEL_84'];Object.assign(data.events[0],{title:privacySentinels[0],thread:privacySentinels[1],model:privacySentinels[2],id:privacySentinels[3],summary:privacySentinels[5]+' '+privacySentinels[7]});data.devices[0].id=privacySentinels[4];data.notes[0].body=privacySentinels[6];let failNext=false,delayNext=false,heldReading=null;const requests=[];
  const context=await browser.newContext({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:1118,height:978},deviceScaleFactor:1,timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/hydration|descendant|unique.*key|uncontrolled/i.test(m.text()))errors.push(m.text());});
  const publication={settings:{enabled:true,url:urls[1]}};
  await page.route('**/api/**',async route=>{
   const req=route.request(),u=new URL(req.url()),body=req.method()==='POST'?req.postDataJSON():null;requests.push({path:u.pathname,query:u.search,body});let json;
   if(u.pathname==='/api/data'){
    if(failNext){failNext=false;return route.fulfill({status:500,json:{error:'测试：暂时无法加载记录'}});}
    const year=u.searchParams.get('year')??today.slice(0,4),delay=delayNext;delayNext=false;
    json={...data,years:[Number(today.slice(0,4)),Number(today.slice(0,4))-1],events:data.events.filter(e=>e.day.startsWith(year)),notes:data.notes.filter(n=>n.day.startsWith(year))};
    if(delay)await new Promise(r=>setTimeout(r,900));
    if(year!==today.slice(0,4)){json.projects=[{...data.projects[0],name:'过期响应项目'}];await new Promise(r=>setTimeout(r,900));}
   }else if(u.pathname==='/api/overview'){
    const es=data.events.filter(e=>(!u.searchParams.get('project')||e.projectId===u.searchParams.get('project'))&&(!u.searchParams.get('model')||e.model===u.searchParams.get('model'))&&(!u.searchParams.get('from')||e.day>=u.searchParams.get('from'))&&(!u.searchParams.get('to')||e.day<=u.searchParams.get('to')));const tokens=es.reduce((n,e)=>n+e.total,0);
    const dates=new Map();for(const event of es)dates.set(event.day,(dates.get(event.day)||0)+event.total);
    json={days:[...dates].map(([day,tokens])=>({day,tokens})),tokens,activeDays:new Set(es.map(e=>e.day)).size,tasks:new Set(es.map(e=>e.thread)).size,projects:new Set(es.map(e=>e.projectId)).size,hasRecords:es.length>0,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:tokens,cnyTokens:0}};
   }else if(u.pathname==='/api/calendar')json=usageCalendar;
   else if(u.pathname==='/api/notes'&&!body){
    json=readingFixture(u,site?'public':'private',data);
    if(heldReading&&u.searchParams.get('day')===heldReading.day){const gate=heldReading;gate.started();await gate.wait;}
   }
   else if(u.pathname==='/api/notes'){
    const old=data.notes.find(n=>n.day===body.day);assert.ok(old,'A test note exists');
    const revision=body.action==='restore'?old.history.find(h=>h.version===body.target):{title:body.title,body:body.body};
    const updated={...old,...revision,day:body.day,version:old.version+1,at:new Date().toISOString(),source:'manual',history:[...old.history,{...old,history:undefined}]};
    data.notes=data.notes.map(n=>n.day===body.day?updated:n);json={note:updated};
   }else if(u.pathname==='/api/projects'&&!body){json=u.searchParams.has('id')?{sources:[{source_key:'fixture-source',label:'示例来源'}],threads:data.events.slice(-3)}:{projects:data.projects};}
   else if(u.pathname==='/api/projects'){
    assert.equal(body.action,'edit','Only simulated project editing should mutate fixtures');data.projects=data.projects.map(p=>p.id===body.id?{...p,...body}:p);json={ok:true};
   }else if(u.pathname==='/api/usage'){
    const es=data.events.filter(e=>(!u.searchParams.get('project')||e.projectId===u.searchParams.get('project'))&&(!u.searchParams.get('model')||e.model===u.searchParams.get('model'))&&(!u.searchParams.get('from')||e.day>=u.searchParams.get('from'))&&(!u.searchParams.get('to')||e.day<=u.searchParams.get('to')));
    const sum=k=>es.reduce((n,e)=>n+e[k],0),offset=Number(u.searchParams.get('offset')||0);const grouped=k=>[...new Set(es.map(e=>e[k]))].map(name=>({name,total:es.filter(e=>e[k]===name).reduce((n,e)=>n+e.total,0)}));
    json={daily:calendar.days.map(d=>({day:d.day,tokens:d.tokens,input:d.tokens,output:0,cached:null,reasoning:null})),summary:{total:sum('total'),input:sum('input'),output:sum('output'),cached:sum('cached'),reasoning:sum('reasoning'),days:30,tasks:es.length,first:es[0]?.day,last:es.at(-1)?.day},availableModels:[...new Set(data.events.map(e=>e.model))],trend:calendar.days,grain:'day',models:grouped('model'),projects:grouped('project'),tasks:es.slice(offset,offset+30),offset,nextOffset:offset+30<es.length?offset+30:null};
    json.trend=json.trend.map(p=>({day:p.day,total:p.tokens}));
   }else if(u.pathname==='/api/publications'){
    if(body)assert.fail('Unexpected publication mutation');json=publication;
   }else assert.fail('Unexpected API route: '+u.pathname);
   await route.fulfill({json});
  });
  await page.goto(url);
  await page.locator(site?'.model-usage tfoot':'.note-title').waitFor();
  await page.locator('.daily-timeline-bar').first().waitFor({state:'attached'});
  for(const [width,height] of [[900,800],[1118,978],[1280,800],[1440,900],[1512,982],[1654,978],[1920,1080],[2560,1600],[2880,1800],[390,844]]){
   await page.setViewportSize({width,height});
   const reader=page.locator(site?'.note-reading':'.note-body').first();
   const metrics=await reader.evaluate(el=>{
    const note=document.querySelector('.note-panel').getBoundingClientRect();
    return {readingHeight:el.clientHeight,readingScroll:el.scrollHeight,noteBottom:note.bottom,
     documentHeight:document.documentElement.scrollHeight,horizontalOverflow:document.documentElement.scrollWidth-innerWidth};
   });
   assert.ok(metrics.horizontalOverflow<=1,JSON.stringify({site,width,height,...metrics}));
   assert.ok(metrics.readingScroll>metrics.readingHeight,'Long content scrolls within the reader');
   if(width>=2560){
    assert.ok(metrics.documentHeight<=height+1&&metrics.noteBottom<=height);
    assert.ok(metrics.readingHeight>=200);
    await reader.focus();
    await page.keyboard.press('PageDown');
    await waitFor(()=>reader.evaluate(e=>e.scrollTop>0),'Keyboard can scroll long notes');
   }
   const colors=await page.locator('.activity-cell.continuous-usage:not(.no-coverage)').evaluateAll(es=>new Set(es.map(e=>e.style.background)).size);
   assert.ok(colors>4,'Usage heatmap has continuous colors');
   const axe=await new AxeBuilder({page}).analyze();const violations=axe.violations.filter(v=>['serious','critical'].includes(v.impact));assert.deepEqual(violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target).slice(0,4)})),[],`A11y ${site} ${width}`);
   await page.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);(document.querySelector('.note-reading')||document.querySelector('.note-body')).scrollTop=0;});await page.screenshot({path:path.join(out,`${site?'public':'personal'}-${width}x${height}.png`)});report.push({site:site?'public':'personal',width,height,...metrics});console.log('PASS layout, chart, keyboard, accessibility:',site,width,height);
  }
  await page.setViewportSize({width:1118,height:978});
  await page.getByRole('tab',{name:'今年',exact:true}).click();
  await page.getByRole('tab',{name:'全部',exact:true}).click();
  const point=page.locator('.daily-timeline-day').first();
  const selected=await point.getAttribute('aria-label');
  await point.click();
  await waitFor(()=>point.getAttribute('aria-pressed').then(v=>v==='true'),'Trend selection commits');
  assert.equal(await point.getAttribute('aria-label'),selected);
  await page.getByRole('button',{name:'回到今天',exact:true}).click();
  await page.waitForURL(u=>u.searchParams.get('date')===today);
  if(site){
   const html=await page.content();
   for(const secret of [...data.projects.map(p=>p.name),...privacySentinels])assert.ok(!html.includes(secret),'Public HTML leaked a private fixture field');
   assert.ok(!requests.some(({path})=>!['/api/calendar'].includes(path)));
   assert.equal(await page.getByRole('button',{name:'导出当前费用报告'}).count(),1);
  }else{
   const nav=name=>page.locator('.sidebar').getByRole('button',{name,exact:true});
   const filter=page.getByRole('combobox',{name:'筛选项目'});
   await filter.click();await page.getByRole('option',{name:data.projects[1].name,exact:true}).click();
   assert.ok((await filter.innerText()).includes(data.projects[1].name));
   await filter.click();await page.getByRole('option',{name:'所有项目',exact:true}).click();

   const prior=data.events[12].day;
   const pending=Promise.withResolvers(),release=Promise.withResolvers();
   heldReading={day:prior,started:pending.resolve,wait:release.promise};
   await page.locator('.daily-timeline-day[data-trend-day="'+prior+'"]').click();
   await Promise.race([pending.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Fixture read was never issued')),5000))]);
   await page.waitForURL(u=>u.searchParams.get('date')===prior);
   await page.getByRole('button',{name:'回到今天',exact:true}).click();
   release.resolve();heldReading=null;
   await page.waitForURL(u=>u.searchParams.get('date')===today);
   await page.getByRole('heading',{name:data.notes.find(n=>n.day===today).title,exact:true}).waitFor();
   await page.reload();
   await page.getByRole('button',{name:'编辑',exact:true}).click();
   await page.getByLabel('日记标题').fill('保存后的测试手记');
   await page.getByLabel('日记正文').fill('第一段测试正文。\n\n第二段测试正文。');
   delayNext=true;
   await page.getByRole('button',{name:'刷新数据',exact:true}).click();
   await page.getByRole('button',{name:'保存日记',exact:true}).click();
   await page.getByRole('heading',{name:'保存后的测试手记'}).waitFor();
   await page.waitForFunction(()=>!document.querySelector('button[aria-label="刷新数据"]').disabled);
   assert.equal(await page.locator('.note-title').innerText(),'保存后的测试手记','A late background read keeps the saved edit');
   await page.getByRole('button',{name:'历史',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'查看 / 比较',exact:true}).last().click();await page.getByRole('dialog').getByRole('button',{name:'恢复所选内容，形成新版本',exact:true}).click();await waitFor(async()=>await page.locator(site?'.model-usage tfoot':'.note-title').innerText()==='初稿','Note version restore updates the UI');
   await nav('项目总览').click();const opener=page.getByRole('button',{name:'整理项目',exact:true}).first();await opener.click();const sheet=page.getByRole('dialog',{name:'整理项目',exact:true});await sheet.waitFor();await sheet.getByRole('combobox',{name:'合并目标'}).click();await page.getByRole('option',{name:data.projects[1].name,exact:true}).click();await sheet.getByRole('button',{name:'合并项目',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});assert.ok(await sheet.isVisible(),'Cancelling merge must keep the project sheet open');await waitFor(async()=>await page.evaluate(()=>document.activeElement?.textContent)==='合并项目','Merge cancel restores focus');
   await sheet.getByRole('textbox',{name:'项目名称',exact:true}).fill('整理后的测试项目');await sheet.getByRole('button',{name:'保存名称与说明',exact:true}).click();await sheet.waitFor({state:'hidden'});await waitFor(async()=>(await page.getByRole('region',{name:'项目列表'}).innerText()).includes('整理后的测试项目'),'Project editing refreshes the list');
   await opener.click();await page.getByRole('dialog',{name:'整理项目',exact:true}).waitFor();await page.keyboard.press('Escape');await sheet.waitFor({state:'hidden'});await waitFor(async()=>await opener.evaluate(e=>e===document.activeElement),'Sheet restores focus to its opener');
   await nav('用量与费用').click();await page.getByRole('button',{name:'活动明细',exact:true}).click();await page.locator('.usage-activity-detail tbody tr').first().waitFor();await page.getByRole('button',{name:'下一页',exact:true}).click();await waitFor(async()=>(await page.locator('.usage-pagination').innerText()).includes('第 2 页'),'Usage pagination advances');await page.getByRole('button',{name:'上一页',exact:true}).click();
   const usageAxe=await new AxeBuilder({page}).analyze();assert.deepEqual(usageAxe.violations.filter(v=>['serious','critical'].includes(v.impact)).map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[]);
   assert.equal(await nav('公开用量').count(),0);
   await nav('设置').click();
   await page.getByRole('heading',{name:'公开用量',level:2}).waitFor();
   await page.getByRole('button',{name:'暂停自动同步',exact:true}).waitFor();
   assert.ok(await page.getByRole('button',{name:'立即同步',exact:true}).isEnabled());
   assert.equal(await page.getByRole('button',{name:/编辑公开|预览/}).count(),0);
   await nav('设置').click();await page.getByRole('heading',{name:'导出与备份'}).waitFor();
   const download=page.waitForEvent('download');
   await page.getByRole('button',{name:/下载年度备份/}).click();
   const exported=JSON.parse(fs.readFileSync(await (await download).path(),'utf8'));
   assert.ok(exported.notes.some(n=>n.day===today&&n.title==='初稿'));assert.equal(await page.getByText('示例预览',{exact:true}).count(),0);await nav('探索总览').click();
   failNext=true;await page.getByRole('button',{name:'刷新数据',exact:true}).click();await page.getByText('测试：暂时无法加载记录').waitFor();await page.getByRole('button',{name:'重试',exact:true}).click();await page.locator('.error-banner').waitFor({state:'hidden'});
  }
  assert.deepEqual(errors,[],'No runtime or hydration errors');console.log('PASS interactions:',site,requests.length,'mock API requests');await context.close();
 }
 fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
}finally{await browser.close();}
