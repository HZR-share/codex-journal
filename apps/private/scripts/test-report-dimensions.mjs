import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {calendar,dataset,today} from './browser-ui-fixtures.mjs';

const fee={usdPico:'1200000000000',cnyPico:'8400000000000',pricedTokens:1000,cnyTokens:1000,unpricedTokens:0};
const day={day:today,tokens:1000,input:800,output:200,cached:50,reasoning:20};
const days=Array.from({length:18},(_,i)=>{
 const date=new Date(today+'T12:00:00Z');
 date.setUTCDate(date.getUTCDate()-17+i);
 return {...day,day:date.toISOString().slice(0,10)};
});
const reports={
 '/api/data':dataset,
 '/api/overview':{fee},
 '/api/usage':{daily:days,summary:{total:1000,tasks:1},availableModels:[],projects:[],models:[],tasks:[],offset:0,nextOffset:null},
 '/api/billing':{revision:1,summary:fee,coverage:calendar.coverage,first:days[0].day,last:today,trend:days.map(d=>({...fee,day:d.day})),models:[],projects:[],tasks:[],availableModels:[],taskCount:0,nextOffset:null},
 '/api/calendar':{...calendar,days:days.map(d=>({...d,usage:{input:d.input,output:d.output,cached:d.cached,reasoning:d.reasoning},billing:fee}))},
 '/api/notes':{notes:[]},
};
const selectors=['.journal-page-heading','.usage-control-bar','.usage-kpis','.usage-analysis-row > :first-child','.usage-analysis-row > :last-child','.usage-trend-chart','.usage-detail-panel','.usage-detail-heading','.usage-detail-panel thead tr','.usage-detail-panel tbody tr'];
const browser=await chromium.launch({channel:'msedge'});
try {
 const pages=[];
 for(const [port,report] of [[5173,'usage'],[5173,'billing'],[5174,'usage']]){
  const page=await browser.newPage({extraHTTPHeaders:{'x-journal-ssr-hydrate':'0'},viewport:{width:2560,height:1600},deviceScaleFactor:1});
  await page.route('**/api/**',route=>route.fulfill({json:reports[new URL(route.request().url()).pathname]??{}}));
  await page.goto('http://127.0.0.1:'+port+'/?page='+report);
  await page.locator('.usage-detail-panel tbody tr').first().waitFor();
  pages.push(page);
 }
 const differences=[];
 for(const [width,height] of [[2560,1600],[2880,1800],[1366,977],[1440,900],[1024,768],[390,844],[320,740]]){
  const sizes=await Promise.all(pages.map(async page=>{
   await page.setViewportSize({width,height});
   return page.evaluate(async selectors=>{
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    const cards=[...document.querySelectorAll('.usage-kpi')];
    const bounds=document.querySelector('.usage-kpis').getBoundingClientRect();
    const billing=!!document.querySelector('.billing-report');
    if(cards.length!==(billing?3:4))throw Error('Unexpected metric count');
    if(cards.some(card=>card.querySelector('p') || getComputedStyle(card,'::after').content==='""'))throw Error('Unexpected metric footer');
    if(!billing && !cards.at(-1).querySelector('.peak-date'))throw Error('Peak date must be rendered on peak card');
    if(!billing && innerWidth>=1366) {
     const [tokens, cost, active, peak] = cards.map(c=>c.getBoundingClientRect());
     const peakDate = cards.at(-1).querySelector('.peak-date').getBoundingClientRect();
     const peakNum = cards.at(-1).querySelector('.usage-kpi-number').getBoundingClientRect();
     if (Math.abs(tokens.top-cost.top)>1 || Math.abs(cost.top-active.top)>1 || Math.abs(active.top-peak.top)>1
       || active.left<cost.right-1 || peak.left<active.right-1
       || peakDate.bottom>peakNum.top+1) throw Error('Metrics must share one compact row with inline metadata');
    }
    const last=cards.at(-1).getBoundingClientRect();
    const border=parseFloat(getComputedStyle(document.querySelector('.usage-kpis')).borderLeftWidth);
    if(Math.abs(last.right-(bounds.right-border))>1 || (billing && innerWidth<=760 && Math.abs(last.left-(bounds.left+border))>1))
     throw Error('Metric row does not fill the report');
    return selectors.map(s=>{
     const box=document.querySelector(s).getBoundingClientRect();
     return [box.x,box.y,box.width,box.height].map(Math.round);
    });
   },selectors);
  }));
  for(const [i,region] of selectors.entries()){
   const [usage,billing]=sizes.map(s=>[...s[i]]);
   // The combined report has a separate summary strip and full-width plot.
   if(i<=2 || region==='.usage-detail-panel' || region==='.usage-detail-heading'){
    const dims=i===1?[0,2,3]:[0,2];
    if(dims.some(k=>Math.abs(usage[k]-billing[k])>1))differences.push({width,region,usage,billing});
   }
   if(region==='.usage-trend-chart')assert.ok(usage[2]>=billing[2] && usage[3]>0);
   // The public report has fewer filters and detail tabs. Compare component widths.
   assert.ok(Math.abs(usage[2]-sizes[2][i][2])<=1,'public '+width+' '+region);
  }
 }
 assert.deepEqual(differences,[]);
 await pages[0].getByRole('button',{name:'项目用量',exact:true}).click();
 assert.equal(await pages[0].locator('.usage-ranking-grid section').count(),1);
 await pages[0].getByRole('button',{name:'模型用量占比'}).click();
 const billing=pages[1];
 await billing.setViewportSize({width:1366,height:977});
 const region=billing.getByRole('region',{name:'每日费用记录'});
 const result=await region.evaluate(async el=>{
  const heading=el.querySelector('thead th');
  const align=element=>getComputedStyle(element).textAlign;
  const cells=[...el.querySelectorAll('tbody tr:first-child td')];
  const pairs=[...el.querySelectorAll('thead th')].map((th,i)=>[align(th),align(cells[i])]);
  const initial=heading.getBoundingClientRect().top;
  el.scrollTop=150;
  await new Promise(requestAnimationFrame);
  return {pairs,scroll:el.scrollTop,shift:heading.getBoundingClientRect().top-initial,
   fits:document.documentElement.scrollHeight<=innerHeight+1};
 });
 assert.deepEqual(result.pairs,[['start','start'],...Array(2).fill(['end','end'])]);
 assert.ok(result.scroll>100 && Math.abs(result.shift)<=1 && result.fits,JSON.stringify(result));
 console.log('Report geometry matches at seven viewport sizes. Billing columns align and the header stays visible while scrolling at 1366×977.');
}finally{await browser.close();}
