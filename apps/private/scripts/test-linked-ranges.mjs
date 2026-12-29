import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const currentYear=Number(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric'}).format(new Date()));
const year=currentYear-1, previous=year-1, selected=`${year}-01-05`, dec=`${previous}-12-31`, jan4=`${year}-01-04`;
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
const add=(day,n)=>{const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const monday=day=>{const d=new Date(day+'T00:00:00Z');return add(day,-((d.getUTCDay()+6)%7));};
const recentStart=add(monday(selected),-77),outside=add(recentStart,-1),weekStart=monday(selected),weekEnd=add(weekStart,6);
const raw=[[outside,400,'task-3','project-3'],[dec,100,'task-1','project-1'],[jan4,200,'task-1','project-1'],[selected,300,'task-2','project-2']];
const fee=n=>({usdPico:String(n*10000000000),cnyPico:String(n*70000000000),pricedTokens:n,unpricedTokens:0,cnyTokens:n});
const events=raw.map(([day,total,thread,project],i)=>({id:'event-'+i,day,occurred:day+'T03:00:00Z',thread,title:'测试任务',summary:'',project,projectId:project,source:'codex',model:'model',input:total,cached:0,output:0,reasoning:0,total}));
const subset=(from='',to='')=>events.filter(e=>(!from||e.day>=from)&&(!to||e.day<=to));
const distinct=(rows,key)=>new Set(rows.map(e=>e[key])).size;
const dataset={events,notes:[],devices:[{id:'fixture',name:'测试设备',synced_at:today+'T03:00:00Z',coverage_start:outside,coverage_end:today}],years:[year,previous],coverage:[{start:outside,end:today}],coverageApproximate:true,projects:[1,2,3].map(n=>({id:'project-'+n,name:'项目 '+n,description:'',pinned:0,color:n,total:0,tasks:0,last_active:today})),schedule:{enabled:false,time:'03:00'}};
const days=events.map(e=>({day:e.day,tokens:e.total,tasks:1,projects:1,tasksIncomplete:false,projectsIncomplete:false,billing:fee(e.total)}));
const week=subset(weekStart,weekEnd);
const periods=[{key:`year:${previous}`,tasks:2,projects:2},{key:`year:${year}`,tasks:2,projects:2},{key:`month:${year}-01`,tasks:2,projects:2},{key:`month:${previous}-12`,tasks:1,projects:1},{key:`week:${weekStart}`,tasks:distinct(week,'thread'),projects:distinct(week,'projectId')},{key:`recent:${selected}`,tasks:2,projects:2}];
const cal={days,coverage:dataset.coverage,coverageApproximate:true,periods,totals:{tasks:3,projects:3,tasksIncomplete:false,projectsIncomplete:false}};
const b=await chromium.launch({headless:true,channel:'msedge'});
try {
 for(const [kind,port] of [['private',5173],['public',5174]]) {
  const p=await b.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},timezoneId:'Asia/Shanghai'}),errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/api/**',r=>{const u=new URL(r.request().url());let value;
   if(u.pathname==='/api/data')value=dataset;
   else if(u.pathname==='/api/calendar')value=cal;
   else if(u.pathname==='/api/notes'){const day=u.searchParams.get('day');value=day?{day,note:null,hasActivity:events.some(e=>e.day===day),projects:[]}:{total:0,notes:[]};}
   else if(u.pathname==='/api/overview'){const rows=subset(u.searchParams.get('from')||'',u.searchParams.get('to')||''),n=rows.reduce((s,e)=>s+e.total,0);value={days:rows.map(e=>({day:e.day,tokens:e.total})),tokens:n,activeDays:distinct(rows,'day'),tasks:distinct(rows,'thread'),projects:distinct(rows,'projectId'),hasRecords:rows.length>0,tasksIncomplete:false,projectsIncomplete:false,fee:fee(n)};}
   else return r.fulfill({status:404,json:{error:'unexpected'}});
   return r.fulfill({json:value});
  });
  await p.goto(`http://127.0.0.1:${port}/`);await p.waitForTimeout(3000);
  const scope=p.getByRole('region',{name:'所选范围统计'});
  const heat=p.getByRole('tablist',{name:'热力图范围'});
  const value=()=>scope.locator('.overview-stat-0 .stat-value');
  const expectValue=v=>value().getByText(v,{exact:true}).waitFor({timeout:10000});
  await expectValue('1,000');
  await p.getByLabel('选择年份').click();
  await p.getByRole('option',{name:String(year),exact:true}).click();
  await p.waitForURL(u=>u.searchParams.get('date')?.startsWith(String(year)));
  await expectValue('1,000');
  await heat.getByRole('tab',{name:'全部',exact:true}).click();
  const cross=p.locator('.activity-cell[data-day="'+dec+'"]');
  assert.equal(await cross.isEnabled(),true);
  await cross.click();
  await p.waitForURL(u=>u.searchParams.get('date')===dec);
  await expectValue('1,000');
  assert.match(await p.locator('.chart-caption').innerText(),/100 Token/);
  await p.getByRole('button',{name:kind==='private'?'阅读后一天':'后一天'}).click();
  await p.waitForURL(u=>u.searchParams.get('date')===add(dec,1));
  await expectValue('1,000');
  assert.equal(await scope.locator('.overview-stat-2 .stat-value').innerText(),'3');
  assert.equal(await scope.locator('.overview-stat-3 .stat-value').innerText(),'3');
  assert.match(await scope.locator('.fee-summary').innerText(),kind==='private'?/\$10\.00/:/¥70\.00/);
  await p.getByRole('button',{name:'回到今天',exact:true}).click();
  await p.waitForURL(u=>u.searchParams.get('date')===today);
  await heat.getByRole('tab',{name:'今年',exact:true}).click();
  await expectValue('1,000');
  for(const [w,h] of [[2560,1600],[2880,1800],[390,844]]){await p.setViewportSize({width:w,height:h});await p.waitForTimeout(250);const m=await p.evaluate(()=>({w:innerWidth,sw:document.documentElement.scrollWidth,h:innerHeight,sh:document.documentElement.scrollHeight}));assert.ok(m.sw<=w+1,JSON.stringify({kind,...m}));if(w>2000)assert.ok(m.sh<=h+1,JSON.stringify({kind,...m}));}
  assert.deepEqual(errors,[]);await p.close();
 }
 console.log('PASS: cross-year heatmap and reading navigation keep all-time totals, unique counts, and costs on both sites');
} finally { await b.close(); }
