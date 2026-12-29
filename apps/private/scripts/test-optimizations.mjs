import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {addDays} from '../lib/journal.ts';
import {dataset,readingFixture,today} from './browser-ui-fixtures.mjs';
import {dashboard} from './public-usage-fixture.mjs';

// All responses are synthetic. Run against local, built sites with SSR data disabled.
const privateBase='http://127.0.0.1:'+(process.env.PRIVATE_PORT||5173);
const publicBase='http://127.0.0.1:'+(process.env.PUBLIC_PORT||5174);
const browser=await chromium.launch(process.env.JOURNAL_QA_BROWSER
 ? {executablePath:process.env.JOURNAL_QA_BROWSER} : {channel:'msedge'});
const errors=[];
const nav=(page,name)=>page.locator('.sidebar nav').getByRole('button',{name,exact:true});
const painted=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
const fee={usdPico:'1000000000000',cnyPico:'7000000000000',pricedTokens:300,unpricedTokens:0,cnyTokens:300};
const days=[-8,-6,-1].map(offset=>({day:addDays(today,offset),tokens:100}));
const overview={days,tokens:300,tasks:1,projects:1,activeDays:3,hasRecords:true,fee};
const report={daily:days.map(d=>({...d,input:80,output:20,cached:5,reasoning:1})),
 summary:{total:300,tasks:1},availableModels:[],models:[{name:"新模型-A",total:225},{name:"新模型-B",total:75}],projects:[],tasks:[],offset:0,nextOffset:null};
const billing={revision:1,summary:fee,coverage:dataset.coverage,trend:[{day:today,...fee}],
 models:[],projects:[],tasks:[],availableModels:[],taskCount:0,nextOffset:null};

async function openPage(){
 const page=await browser.newPage({viewport:{width:2560,height:1600},timezoneId:'Asia/Hong_Kong',
  reducedMotion:'reduce',extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'}});
 page.setDefaultTimeout(10000);
 page.on('pageerror',error=>errors.push(error.message));
 await page.clock.install({time:new Date(today+'T10:00:00+08:00')});
 return page;
}

async function privatePage({date=today,failFee=false}={}){
 const page=await openPage();
 const fixture=structuredClone(dataset);
 fixture.notes=[...days.map(d=>d.day),date].map(day=>({...dataset.notes.at(-1),day,title:'测试日期 '+day}));
 const reads={usage:0,fee:0,billing:0};
 const notes=[];
 const gate=Promise.withResolvers();
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url());
  const path=url.pathname;
  if(path==='/api/notes')notes.push(url.searchParams.get('day'));
  const reading=readingFixture(url,'private',fixture);
  if(reading)return route.fulfill({json:reading});
  if(path==='/api/overview'&&url.searchParams.get('view')==='fee'){
   if(++reads.fee===1){
    await gate.promise;
    if(failFee)return route.fulfill({status:503,json:{error:'预取失败'}});
   }
   return route.fulfill({json:{fee}});
  }
  if(path==='/api/overview')return route.fulfill({json:overview});
  if(path==='/api/usage'){reads.usage++;return route.fulfill({json:report});}
  if(path==='/api/billing'){reads.billing++;return route.fulfill({json:billing});}
  errors.push('Unexpected private request '+url);
  return route.abort();
 });
 await page.goto(privateBase+'/?date='+date,{waitUntil:'networkidle'});
 await page.locator('.daily-timeline-scroll').waitFor();
 await page.getByRole('heading',{name:'测试日期 '+date}).waitFor();
 assert.deepEqual(notes,[date]);
 assert.deepEqual(reads,{usage:0,fee:0,billing:0});
 return {page,reads,notes,gate};
}

async function warmReports(failFee){
 const {page,reads,gate}=await privatePage({failFee});
 try{
  const refresh=page.getByRole('button',{name:'刷新数据',exact:true});
  await Promise.all([
   page.waitForResponse(r=>new URL(r.url()).pathname==='/api/data'),
   refresh.click(),
  ]);
  await page.locator('button[aria-label="刷新数据"]:enabled').waitFor();
  // Keep the first fee read pending until both user-initiated effects have run.
  const usage=nav(page,'用量与费用');
  await Promise.all([
   page.waitForRequest(r=>new URL(r.url()).searchParams.get('view')==='fee'),
   usage.hover(),
  ]);
  await usage.click();
  await page.locator('.usage-kpi-number strong[title="300"]').first().waitFor();
  assert.deepEqual(reads,{usage:1,fee:1,billing:0},'Join the in-flight fee request after refresh');
  gate.resolve();
  await page.locator('.usage-kpis .usage-kpi:nth-child(2)').getByText('¥7.00',{exact:true}).waitFor();
  assert.deepEqual(reads,{usage:1,fee:failFee?2:1,billing:0},'Only a failed prefetch needs another read');
  if(!failFee){
   const bill=page.getByRole('button',{name:'费用明细',exact:true});
   const billRead=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api/billing');
   await Promise.all([billRead(),bill.focus()]);
   await bill.press('Enter');
   await page.locator('.billing-report[aria-busy="false"] .fee-tasks tbody tr').first().waitFor();
   assert.deepEqual(reads,{usage:1,fee:1,billing:1},'A focus-warmed bill is reused after refresh');
   await Promise.all([billRead(),refresh.click()]);
   await page.locator('.billing-report[aria-busy="false"]').waitFor();
   assert.equal(reads.billing,2,'Explicit refresh cannot reuse the retained bill');
  }
  if(failFee){
   await page.getByRole('button',{name:'模型用量占比'}).click();
   await page.locator('.model-shares tbody tr').first().waitFor();
   assert.deepEqual(await page.locator('.model-shares strong').allTextContents(),['75.00%','25.00%']);
  }
  console.log('PASS private report prefetch', {failFee,...reads});
 }finally{gate.resolve();await page.close();}
}

async function idleNeighbours(){
 const gap=addDays(today,-5);
 const {page,notes}=await privatePage({date:gap});
 try{
  const chart=page.locator('.daily-timeline-scroll');
  const [first,selected,last]=days.map(d=>d.day);
  await chart.focus();
  const noteRead=day=>page.waitForResponse(r=>new URL(r.url()).searchParams.get('day')===day);
  await Promise.all([noteRead(first),noteRead(last),page.keyboard.press('ArrowLeft')]);
  await page.waitForURL(u=>u.searchParams.get('date')===selected);
  await page.getByRole('heading',{name:'测试日期 '+selected}).waitFor();
  assert.ok(await chart.evaluate(el=>el===document.activeElement));
  await painted(page);
  assert.deepEqual(notes.slice(1).sort(),[first,selected,last]);
  for(let i=0;i<2;i++){
   await Promise.all([
    noteRead(selected),
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/overview'),
    page.clock.fastForward(61000),
   ]);
   // Let the 180 ms speculative debounce expire even after the refreshed overview arrives.
   await painted(page);
   await page.clock.fastForward(400);
   await painted(page);
  }
  assert.deepEqual(notes.slice(4),[selected,selected],'Polling may refresh only the selected day');
  console.log('PASS sparse ArrowLeft, selected day and two idle polling cycles',notes);
 }finally{await page.close();}
}

async function restoredRange(){
 const page=await openPage();
 const paths=[];
 const data=dashboard(1,today);
 await page.route('**/api/**',route=>{
  const url=new URL(route.request().url());
  paths.push(url.pathname+url.search);
  return route.fulfill({json:data});
 });
 try{
  const preset=page.getByRole('group',{name:'用量日期范围'}).locator('[aria-pressed="true"]');
  const range=page.locator('.usage-trend-panel .usage-panel-heading p');
  await page.goto(publicBase+'/?page=usage',{waitUntil:'networkidle'});
  await preset.filter({hasText:'全部时间'}).waitFor();
  const usage=page.locator('.usage-dashboard');
  assert.doesNotMatch(await usage.innerText(),/未同步|总用量 ÷ 活跃天数|（人民币）/);
  await usage.getByRole('button',{name:'模型用量占比'}).click();
  const shares=usage.locator('.model-shares');
  await shares.waitFor();
  assert.match(await shares.innerText(),/vendor\/新模型-v2/);
  assert.deepEqual(await shares.locator('strong').allTextContents(),['98.39%','1.61%']);
  await page.getByRole('button',{name:'近7天',exact:true}).click();
  const seven=range.filter({hasText:addDays(today,-6)+' — '+today});
  await seven.waitFor();
  assert.deepEqual(await shares.locator('strong').allTextContents(),['98.63%','1.37%']);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await shares.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await page.setViewportSize({width:2560,height:1600});
  await nav(page,'探索总览').click();
  await page.locator('.daily-timeline-scroll').waitFor();
  await nav(page,'用量与费用').click();
  await preset.filter({hasText:'近7天'}).waitFor();
  await seven.waitFor();
  assert.deepEqual(paths,['/api/calendar?view=dashboard'],'Changing panels uses the existing dashboard');
  await page.reload({waitUntil:'networkidle'});
  await preset.filter({hasText:'全部时间'}).waitFor();
  await range.filter({hasText:data.days[0].day+' — '+today}).waitFor();
  console.log('PASS public direct URL, restored range on return, default range on reload');
 }finally{await page.close();}
}

try{
 await warmReports(false);
 await warmReports(true);
 await idleNeighbours();
 await restoredRange();
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
