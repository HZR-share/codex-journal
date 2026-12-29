import {longDashboard} from './public-usage-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {AxeBuilder} from '@axe-core/playwright';
import {readingFixture,dataset, calendar, today} from './browser-ui-fixtures.mjs';

// All API traffic is fulfilled locally. No edit or publication reaches a Site.
const out='outputs/optimization';
fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({headless:true,channel:'msedge'}),report=[];
const fee={usdPico:'416900000000000',cnyPico:'2787650000000000',pricedTokens:1000,unpricedTokens:0,cnyTokens:1000};
const daily=calendar.days.map(d=>({day:d.day,tokens:d.tokens,input:Math.round(d.tokens*.9),output:d.tokens-Math.round(d.tokens*.9),cached:null,reasoning:null}));
const overview={days:daily,tokens:daily.reduce((s,d)=>s+d.tokens,0),activeDays:daily.length,tasks:402,projects:4,hasRecords:true,fee};
const usage={daily,summary:{total:overview.tokens,tasks:402},availableModels:['test-model'],projects:[],models:[],tasks:[],offset:0,nextOffset:null};
try {
 for(const [kind,port] of [['private',5173],['public',5174]]) {
  const context=await browser.newContext({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},deviceScaleFactor:1,timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce'});
  const page=await context.newPage(),errors=[],requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',r=>requests.push(r.url()));
  const data=structuredClone(dataset),usageCalendar=longDashboard();
  const longBody=Array.from({length:100},(_,i)=>`第 ${i+1} 段：整理今天的探索，记录值得继续思考的问题。`).join('\n');
  data.notes.find(n=>n.day===today).body=longBody;

  let release;
  const gate=new Promise(resolve=>release=resolve);
  await page.route('**/api/**',async route=>{
   await gate;
   const url=new URL(route.request().url()),path=url.pathname;
   const responses={
    '/api/data':data,'/api/calendar':usageCalendar,
    '/api/overview':overview,'/api/usage':usage,
    '/api/billing':{revision:1,summary:fee,coverage:calendar.coverage,trend:daily.map(d=>({...fee,day:d.day})),models:[],projects:[],tasks:[],availableModels:[],nextOffset:null,taskCount:0},
    '/api/billing/config':{revision:1,prices:[],fx:[]},
    '/api/publications':{settings:{enabled:true,url:''},publication:null},
   };
   return route.fulfill({json:readingFixture(url,kind,data)??responses[path]??{}});
  });
  await page.goto(`http://127.0.0.1:${port}/?date=${today}`,{waitUntil:'domcontentloaded'});
  if(kind==='private')await page.locator('.note-loading').waitFor();
  else await page.getByText('正在加载用量…',{exact:true}).waitFor();
  assert.equal(await page.locator('.overview-summary').getAttribute('aria-busy'),'true');
  if(kind==='private')assert.equal(await page.locator('.empty-note').count(),0,'Do not show an empty record before its request finishes');
  assert.ok(!requests.some(u=>/recharts|\/components\/ui\/chart\.tsx|journal-date-picker\.tsx|workspace-panels\.tsx|billing-panel\.tsx/.test(u)),'Home must not request heavy charts, date picker or management modules before hydration');
  release();
  await page.locator(kind==='public'?'.model-usage tfoot':'.note-title').waitFor();
  if(kind==='private')assert.equal(requests.filter(u=>new URL(u).pathname==='/api/overview').length,1,'Cold start issues only one overview request');
  await page.waitForFunction(()=>document.querySelector('.overview-summary')?.getAttribute('aria-busy')==='false');

  for(const [width,height] of [[2560,1600],[2880,1800],[1280,800],[900,800],[390,844],[320,740]]) {
   await page.setViewportSize({width,height});
   const m=await page.evaluate(()=>{
    const reading=document.querySelector('.note-reading')||document.querySelector('.note-body');
    const box=document.querySelector('.note-panel').getBoundingClientRect();
    return {width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,noteBottom:box.bottom,readingHeight:reading.clientHeight,readingScroll:reading.scrollHeight};
   });
   assert.ok(m.width<=width+1,JSON.stringify({kind,width,...m}));
   if(width>=2560){assert.ok(m.height<=height+1);assert.ok(m.noteBottom<=height+1);assert.ok(m.readingHeight>=200);}
   assert.ok(m.readingScroll>m.readingHeight,'Long content scrolls in their reading region');
   if(width===390) {
    const buttons=await page.locator('.mobile-nav button').evaluateAll(nodes=>nodes.map(n=>({height:n.clientHeight,width:n.clientWidth,scroll:n.scrollWidth})));
    assert.ok(buttons.every(b=>b.height>=44&&b.scroll<=b.width+2),'Mobile navigation is readable and touch-sized');
    await page.waitForFunction(()=>{const outer=document.querySelector('.activity-heat-scroll').getBoundingClientRect(),cell=document.querySelector('.activity-cell[aria-pressed="true"]').getBoundingClientRect();return cell.left>=outer.left&&cell.right<=outer.right;});
   }
   if([2560,390].includes(width))await page.screenshot({path:`${out}/${kind}-${width}.png`,fullPage:width===390,animations:'disabled'});
   report.push({kind,width,height,...m});
  }
  await page.setViewportSize({width:2560,height:1600});
  await page.getByRole('button',{name:kind==='private'?'阅读前一天':'前一天',exact:true}).click();
  const previous=new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10);
  await page.waitForURL(u=>u.searchParams.get('date')===previous);
  await page.getByRole('button',{name:kind==='private'?'阅读后一天':'后一天',exact:true}).click();
  await page.waitForURL(u=>u.searchParams.get('date')===today);
  assert.equal(await page.getByRole('button',{name:kind==='private'?'阅读后一天':'后一天',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:kind==='private'?/^阅读日期/:/^用量日期/}).click();
  await page.locator('.journal-date-popover').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button',{name:kind==='private'?/^阅读日期/:/^用量日期/}).evaluate(e=>e===document.activeElement),true,'Date dialog restores focus');

  const timeline=page.locator('.daily-timeline-scroll');
  assert.equal(await page.locator('.daily-timeline-day:not([tabindex="-1"])').count(),0);
  await timeline.focus();await page.keyboard.press('Home');
  const first=await page.locator('.daily-timeline-day').first().getAttribute('data-trend-day');
  await page.waitForURL(u=>u.searchParams.get('date')===first);
  await page.getByRole('button',{name:'回到今天',exact:true}).click();
  await page.waitForURL(u=>u.searchParams.get('date')===today);

  if(kind==='private') {
   await page.getByRole('combobox',{name:'筛选来源',exact:true}).click();
   await page.getByRole('option',{name:'Antigravity',exact:true}).click();
   await page.getByRole('button',{name:'重置筛选',exact:true}).waitFor();
   const filteredAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
   assert.deepEqual(filteredAxe.violations.map(v=>v.id),[]);
   await page.getByRole('button',{name:'重置筛选',exact:true}).click();
   assert.equal(await page.getByRole('button',{name:'重置筛选'}).count(),0);
   assert.match(await page.getByRole('combobox',{name:'筛选来源',exact:true}).innerText(),/全部来源/);
   for(const name of ['项目总览','费用明细','设置']) {
    if(name==='费用明细')await page.locator('.sidebar nav').getByRole('button',{name:'用量与费用'}).click();await (name==='费用明细'?page:page.locator('.sidebar nav')).getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name:name==='费用明细'?'用量与费用':name,exact:true,level:1}).waitFor();
    assert.equal(await page.getByRole('button',{name:'刷新数据',exact:true}).filter({visible:true}).count(),1);
    if(name==='费用明细') {
     await page.locator('.billing-workspace').getByRole('button',{name:/^开始日期/}).click();
     await page.locator('.journal-date-popover').waitFor();await page.keyboard.press('Escape');
     await page.locator('.fee-chart svg').first().waitFor();
    }
   }
   await page.locator('.sidebar nav').getByRole('button',{name:'项目总览',exact:true}).click();
   await page.getByRole('searchbox',{name:'搜索项目'}).fill('保留搜索状态');
   await page.locator('.sidebar nav').getByRole('button',{name:'用量与费用'}).click();await page.getByRole('button',{name:'费用明细',exact:true}).click();
   await page.getByRole('button',{name:'价格与汇率',exact:true}).click();
   await page.getByRole('heading',{name:'价格与汇率',exact:true}).waitFor();
   await page.locator('.sidebar nav').getByRole('button',{name:'项目总览',exact:true}).click();
   assert.equal(await page.getByRole('searchbox',{name:'搜索项目'}).inputValue(),'保留搜索状态');
   await page.locator('.sidebar nav').getByRole('button',{name:'用量与费用'}).click();await page.getByRole('button',{name:'费用明细',exact:true}).click();
   await page.getByRole('button',{name:'返回费用',exact:true}).waitFor();
   assert.equal(await page.locator('.workspace-loading').count(),0);
   await page.locator('.sidebar nav').getByRole('button',{name:'探索总览',exact:true}).click();
  }
  await page.locator(kind==='public'?'.model-usage tfoot':'.note-title').waitFor();
  const homeAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  assert.deepEqual(homeAxe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,html:n.html}))})),[]);
  await page.locator('.sidebar nav').getByRole('button',{name:'用量与费用',exact:true}).click();
  await page.locator('.usage-daily-table tbody tr').first().waitFor();
  await page.locator('.usage-trend-chart svg').first().waitFor();
  await page.getByRole('button',{name:'累计',exact:true}).click();
  await page.locator('svg[aria-label^=累计用量]').first().waitFor();
  const usageAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  assert.deepEqual(usageAxe.violations.map(v=>({id:v.id,nodes:v.nodes.length})),[]);
  if(kind==='public') {
   const body=await page.locator('body').innerText();
   for(const secret of [dataset.projects[0].name,dataset.events[0].title,dataset.events[0].model])if(secret)assert.ok(!body.includes(secret));
   assert.ok(!requests.some(u=>/\/api\/(notes|data|projects|billing|publications|overview)(\?|$)/.test(u)),'Public adapter only requests public endpoints');
   const links=page.locator('.sidebar-projects .project-link');
   const recent=[];
   for(const [index,d] of usageCalendar.days.slice(-5).reverse().entries()) {
    await links.nth(index).hover();
    const hint=page.getByRole('tooltip').filter({hasText:d.day.slice(5)});
    await hint.waitFor({timeout:3500});
    recent.push(await hint.textContent());
   }
   assert.deepEqual(await links.locator('time').allTextContents(),usageCalendar.days.slice(-5).reverse().map(d=>d.day.slice(5).replace('-','/')));
   assert.equal(await links.locator('b').first().textContent(),'29629.63亿');
   assert.deepEqual(recent,usageCalendar.days.slice(-5).reverse().map(d=>d.day+' · '+d.tokens.toLocaleString('zh-CN')+' Token'));
  }
  assert.deepEqual(errors,[],'No runtime or hydration errors');
  await context.close();
  console.log(`PASS ${kind}: initial loading, deferred modules, 6 viewport sizes, note scrolling, date and timeline keyboard navigation, page headings, chart loading, accessibility and public boundaries`);
 }
 fs.writeFileSync(`${out}/browser-report.json`,JSON.stringify(report,null,2));
} finally {await browser.close();}
