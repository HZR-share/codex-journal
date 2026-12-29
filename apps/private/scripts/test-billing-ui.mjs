import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {AxeBuilder} from '@axe-core/playwright';
import {dataset,calendar,readingFixture,today} from './browser-ui-fixtures.mjs';
import {priceEvent,addTotal,emptyTotal} from '../lib/billing-core.ts';
const out='outputs/billing-ui';fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({headless:true,channel:'msedge'});
try{
 for(const publicSite of [false,true]){
  const context=await browser.newContext({viewport:{width:2560,height:1600},deviceScaleFactor:1,locale:'zh-CN',timezoneId:'Asia/Hong_Kong',acceptDownloads:true});
  await context.setExtraHTTPHeaders({ 'x-journal-ssr-hydrate': '0' });
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let settings={revision:0,prices:[{model:'test-model',effective:today.slice(0,7)+'-01',input:'2',cached:'0.1',output:'10',source:'https://developers.openai.com/api/docs/pricing',verified:today}],fx:[]};
  const es=Array.from({length:45},(_,i)=>({id:'event-'+i,day:today,occurred:today+'T03:00:00Z',thread:'thread-'+i,title:'测试任务 '+i,project:'测试项目',model:i%5?'test-model':'unknown',input:1000000,cached:600000,output:100000,total:1100000}));
  const liveFx={rate:'7.200000',asOf:new Date().toISOString(),checkedAt:new Date().toISOString(),kind:'market_daily',marketSession:'interbank_closed',stale:false,delaySeconds:0,provider:'exchangerate-api.com'};
  settings.liveFx=liveFx;
  const total=config=>es.reduce((s,e)=>addTotal(s,priceEvent(e,config)),emptyTotal());
  const report=u=>{const offset=Number(u.searchParams.get('offset')||0);const summary=total(settings);return {summary,currentPriceTokens:1100000,unpricedReasons:{removedModel:0,beforePriceEffective:0,missingPrice:9900000},liveFx,coverage:[{start:today,end:today}],revision:settings.revision,trend:[{day:today,...summary}],models:[{name:'test-model',total:summary}],projects:[{name:'测试项目',total:summary}],tasks:es.slice(offset,offset+30).map(e=>({...e,cost:priceEvent(e,settings)})),taskCount:45,nextOffset:offset+30<45?offset+30:null,availableModels:['test-model','unknown'],first:today,last:today};};
  let saves=0;const sourceQueries=[];
  await page.route('**/api/**',async route=>{const req=route.request(),u=new URL(req.url()),b=req.method()==='POST'?req.postDataJSON():null;let json;
   if(u.pathname==='/api/data'){
    const device=dataset.devices[0];
    json={...dataset,devices:[{...device,client:'Codex'},{...device,id:'fixture-antigravity',name:'Antigravity',hostName:device.name,client:'Antigravity'}],events:dataset.events.map((e,i)=>({...e,source:i%2?'codex':'antigravity'}))};
   }
   else if(u.pathname==='/api/billing/config'){
    if(!b)json=settings;
    else if(b.action==='sync')json={config:settings,updated:0,matched:1,publication:'published'};
    else if(b.action==='preview')json={before:total(settings),after:total(b.config),affectedTokens:es.reduce((s,e)=>s+e.total,0),fingerprint:'previewed'};
    else {assert.equal(b.fingerprint,'previewed');saves++;settings={...b.config,revision:settings.revision+1};json={config:settings,publication:'published'};}
   }else if(u.pathname==='/api/billing'){sourceQueries.push(u.searchParams.get('source'));json=report(u);
    if(u.searchParams.get('export')==='1'){
     json.snapshot='a'.repeat(64);
     if(u.searchParams.get('offset')==='30')assert.equal(u.searchParams.get('snapshot'),json.snapshot);
    }}
   else if(u.pathname==='/api/usage')json={tasks:[],summary:{tasks:0},nextOffset:null,snapshot:'b'.repeat(64)};
   else if(u.pathname==='/api/calendar')json={...calendar,liveFx,days:calendar.days.map(d=>({...d,billing:{...emptyTotal(),unpricedTokens:d.tokens}}))};
   else if(u.pathname==='/api/notes')json=readingFixture(u,'private');
   else return route.fulfill({status:404,json:{error:'Unexpected test endpoint'}});
   return route.fulfill({json});
  });
  await page.goto('http://127.0.0.1:'+(publicSite?'5174':'5173/?page=billing'));
  if(!publicSite){await page.getByRole('region',{name:'每日费用记录'}).getByText(today,{exact:true}).waitFor({timeout:10000}).catch(async e=>{await page.screenshot({path:out+'/failure.png',fullPage:true});console.log(await page.locator('body').innerText(),errors);throw e;});}
  else await page.locator('.fee-summary').waitFor();
  for(const phrase of ['未完整报告','缺失覆盖不代表零用量','未计价记录不计入金额','首尾范围','缺口待确认','有日记']) assert.equal(await page.getByText(phrase,{exact:false}).count(),0,'Unexpected explanatory text: '+phrase);
  for(const size of [{width:2560,height:1600},{width:2880,height:1800},{width:390,height:844}]){
   if(!publicSite){assert.equal(await page.locator('.billing-report .usage-kpi').count(),3);assert.equal(await page.getByText('未计价用量',{exact:true}).count(),0);}
   await page.setViewportSize(size);await page.waitForTimeout(350);
   const metrics=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,summaryBottom:document.querySelector('.billing-report .usage-kpis,.overview-billing .fee-summary').getBoundingClientRect().bottom,tasksBottom:document.querySelector('.fee-tasks')?.getBoundingClientRect().bottom,footerBottom:document.querySelector('.home-dashboard')?.getBoundingClientRect().bottom}));
   if(metrics.scrollWidth>size.width+1){console.log(await page.evaluate(()=>Array.from(document.querySelectorAll('body *')).filter(e=>e.getBoundingClientRect().right>innerWidth+1).slice(0,12).map(e=>({tag:e.tagName,cls:e.className,right:e.getBoundingClientRect().right}))));await page.screenshot({path:out+'/mobile-failure.png',fullPage:true});}assert.ok(metrics.scrollWidth<=size.width+1,'No horizontal overflow: '+JSON.stringify(metrics));
   if(size.width>=2560){assert.ok(metrics.scrollHeight<=size.height+1,'One screen: '+JSON.stringify(metrics));assert.ok((metrics.tasksBottom||metrics.footerBottom)<=size.height,'Last panel visible');}
   await page.screenshot({path:`${out}/${publicSite?'public':'private'}-${size.width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:2560,height:1600});
  if(!publicSite){
   await page.getByRole('slider',{name:'每日费用，方向键查看各期'}).waitFor();
   await page.getByRole('button',{name:'累计费用'}).click();await page.locator('.fee-chart svg path').waitFor({state:'attached'});
   await page.getByRole('button',{name:'每日费用'}).click();
   assert.equal(await page.getByText('估算口径与汇率',{exact:true}).count(),0);
   await page.getByRole('button',{name:'按项目'}).click();await page.getByRole('region',{name:'费用排行',exact:true}).getByText('测试项目').waitFor();
   await page.getByRole('button',{name:'按模型'}).click();
   await page.getByRole('button',{name:'项目与模型'}).click();
   await page.getByRole('region',{name:'项目费用',exact:true}).getByText('测试项目').waitFor();
   await page.getByRole('region',{name:'模型费用',exact:true}).getByText('test-model').waitFor();
   await page.getByRole('button',{name:'活动明细'}).click();
   await page.getByRole('region',{name:'活动费用明细'}).getByText('测试任务 0',{exact:true}).waitFor();
   await page.getByRole('button',{name:'下一页',exact:true}).click();await page.getByText('第 2 页 · 45 条').waitFor();
   assert.equal(await page.getByRole('button',{name:'导出当前费用报告'}).count(),0);
   assert.equal(await page.getByRole('button',{name:'价格与汇率'}).count(),0);
   await page.locator('.sidebar').getByRole('button',{name:'设置',exact:true}).click();
   await page.getByText('测试设备 · Codex',{exact:true}).waitFor();
   await page.getByText('测试设备 · Antigravity',{exact:true}).waitFor();
   const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出费用明细'}).click();const file=await download;const exported=JSON.parse(fs.readFileSync(await file.path(),'utf8'));assert.equal(exported.tasks.length,45);assert.equal(exported.nextOffset,null);
   const usageDownload=page.waitForEvent('download');await page.getByRole('button',{name:'导出用量报告'}).click();assert.equal((await usageDownload).suggestedFilename(),'codex-usage-all.json');
   await page.getByRole('button',{name:'管理价格与汇率'}).click();await page.getByRole('heading',{name:'估算口径与汇率'}).waitFor();
   await page.getByRole('button',{name:'从 models.dev 同步'}).click();await page.getByText('已匹配 1 个模型，更新 0 个价格版本。').waitFor();
   await page.getByLabel('计价模型',{exact:true}).fill('test-model');await page.getByRole('textbox',{name:'输入单价',exact:true}).fill('3');await page.getByRole('textbox',{name:'缓存输入单价',exact:true}).fill('0.1');await page.getByRole('textbox',{name:'输出单价',exact:true}).fill('10');
   await page.getByRole('button',{name:'预览变更'}).click();await page.getByRole('heading',{name:'变更影响 · 全部已同步记录'}).waitFor();assert.equal(saves,0,'Preview does not save');
   await page.getByRole('button',{name:'确认保存此版本'}).click();await page.getByText('设置已保存，费用已重新计算。').waitFor();assert.equal(saves,1);await page.getByText('1 USD = 7.200000 CNY',{exact:false}).waitFor();
   await page.screenshot({path:out+'/settings.png',fullPage:true});
   await page.getByRole('button',{name:'返回设置'}).click();await page.locator('.sidebar').getByRole('button',{name:'用量与费用',exact:true}).click();await page.getByRole('button',{name:'费用明细',exact:true}).click();await page.getByRole('button',{name:'每日记录'}).click();await page.getByRole('region',{name:'每日费用记录'}).waitFor();
  }
  if(publicSite){assert.equal(await page.locator('.overview-billing .fee-coverage').count(),0);assert.equal(await page.locator('.overview-billing a,.overview-billing button').count(),0);assert.equal(await page.getByRole('button',{name:/导出/}).count(),0);}

  if(!publicSite){
   await page.getByLabel('费用来源',{exact:true}).click();await page.getByRole('option',{name:'Antigravity',exact:true}).click();await page.waitForTimeout(150);assert.ok(sourceQueries.includes('antigravity'));
   await page.getByLabel('费用来源',{exact:true}).click();await page.getByRole('option',{name:'Codex',exact:true}).click();await page.waitForTimeout(150);assert.ok(sourceQueries.includes('codex'));
   await page.getByLabel('费用来源',{exact:true}).click();await page.getByRole('option',{name:'全部来源',exact:true}).click();
  }
  const axe=await new AxeBuilder({page}).include(publicSite?'.overview-summary':'.billing-workspace').analyze();assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)).map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[]);
  assert.deepEqual(errors,[]);await context.close();
 }
 console.log('PASS: both Sites at 2560×1600, 2880×1800 and mobile; settings preview/save, pagination, full export, accessibility, no page errors');
}finally{await browser.close();}
