import {longDashboard} from './public-usage-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {AxeBuilder} from '@axe-core/playwright';
import {dataset,calendar,readingFixture,today} from './browser-ui-fixtures.mjs';
const browser=await chromium.launch({headless:true,channel:'msedge'}),result=[];
fs.mkdirSync('outputs/review-qa',{recursive:true});
try {
 for(const [kind,port] of [['private',5173],['public',5174]]){
  const data=structuredClone(dataset),usageCalendar=longDashboard(),requests=[],errors=[];
  const longTitle='完整长标题'.repeat(20),longBody=Array.from({length:100},(_,i)=>`第${i}段：探索、记录、整理，让想法逐渐清晰。`).join('\n');
  data.notes.find(n=>n.day===today).title=longTitle;data.notes.find(n=>n.day===today).body=longBody;

  const ctx=await browser.newContext({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'}),p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/api/**',async r=>{
   const q=new URL(r.request().url()),body=r.request().method()==='POST'?r.request().postDataJSON():null;requests.push({path:q.pathname,body});
   if(kind==='public')assert.equal(q.pathname,'/api/calendar');
   if(q.pathname==='/api/data')return r.fulfill({json:data});
   if(q.pathname==='/api/calendar')return r.fulfill({json:usageCalendar});
   if(q.pathname==='/api/notes'&&!body)return r.fulfill({json:readingFixture(q,kind,data)});
   if(q.pathname==='/api/overview')return r.fulfill({json:{days:calendar.days,tokens:100,activeDays:2,tasks:3,projects:2,hasRecords:true,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:100,cnyTokens:0}}});
   if(q.pathname==='/api/notes'&&body){return r.fulfill({status:409,json:{error:'日记版本冲突，请保留草稿'}});}
   return r.fulfill({json:{settings:{enabled:true},notes:[],projects:data.projects,summary:{total:0,tasks:0,days:0},availableModels:[],trend:[],models:[],tasks:[],nextOffset:null}});
  });
  await p.goto(`http://127.0.0.1:${port}`);await p.locator(kind==='public'?'.model-usage tfoot':'.note-title').waitFor();
  for(const [width,height] of [[2560,1600],[2880,1800],[1920,1080],[1280,800],[390,844]]){
   await p.setViewportSize({width,height});await p.waitForTimeout(250);
   const m=await p.evaluate(()=>{const e=document.querySelector('.note-reading')||document.querySelector('.note-body');return {scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,readingHeight:e.clientHeight,readingScroll:e.scrollHeight,noteBottom:document.querySelector('.note-panel').getBoundingClientRect().bottom};});
   assert.ok(m.scrollWidth<=width+1,JSON.stringify({kind,width,height,...m}));
   if(width>=2560){assert.ok(m.scrollHeight<=height+1,JSON.stringify({kind,width,height,...m}));assert.ok(m.readingHeight>=200,JSON.stringify({kind,width,height,...m}));assert.ok(m.readingScroll>m.readingHeight);}
   assert.ok(m.readingScroll>m.readingHeight,'Long content scrolls inside the reading region at every size');
   if(width===390){
    const reader=p.getByRole('region',{name:kind==='private'?'手记正文':'分模型用量和估算费用'});
    await reader.scrollIntoViewIfNeeded();
    await reader.focus();
    assert.ok(await reader.evaluate(el=>el===document.activeElement));
   }
   await p.screenshot({path:`outputs/review-qa/${kind}-${width}.png`,fullPage:width<2560});result.push({kind,width,height,...m});
  }
  await p.setViewportSize({width:2560,height:1600});
  const cell=p.locator('.activity-cell[tabindex="0"]');
  await cell.focus();
  const before=await cell.getAttribute('data-day');
  await p.keyboard.press('ArrowUp');
  assert.notEqual(await p.locator('.activity-cell:focus').getAttribute('data-day'),before);
  assert.equal(await cell.count(),1);
  if(kind==='private'){
   await p.getByRole('button',{name:'编辑',exact:true}).click();
   await p.getByLabel('日记标题').fill('保留的会话草稿');
   await p.getByLabel('日记正文').fill('离开日期后仍然可以恢复。');
   await p.getByRole('button',{name:'保留草稿并关闭',exact:true}).click();
   await p.getByRole('button',{name:'阅读前一天'}).click();
   await p.waitForURL(u=>u.searchParams.get('date')!==today);
   await p.getByRole('button',{name:'阅读后一天'}).click();
   await p.waitForURL(u=>u.searchParams.get('date')===today);
   await p.getByRole('button',{name:'恢复草稿',exact:true}).click();
   assert.equal(await p.getByLabel('日记标题').inputValue(),'保留的会话草稿');
   await p.getByRole('button',{name:'刷新数据',exact:true}).click();await p.getByRole('button',{name:'保存日记',exact:true}).click();await p.getByText('日记版本冲突，请保留草稿').waitFor();assert.equal(await p.getByLabel('日记标题').inputValue(),'保留的会话草稿');
  }else{
   await p.locator('.sidebar .nav-item').filter({hasText:'用量与费用'}).click();await p.getByRole('heading',{name:'用量与费用',exact:true}).waitFor();
  }
  const a11y=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();assert.deepEqual(a11y.violations.map(v=>({id:v.id,nodes:v.nodes.length})),[]);
  assert.deepEqual(errors,[]);await ctx.close();
 }
 fs.writeFileSync('outputs/review-qa/report.json',JSON.stringify(result,null,2));console.log('PASS: both viewport targets, natural medium/mobile flow, long reading, keyboard selection, retained drafts/conflicts, public navigation and axe');
}finally{await browser.close();}
