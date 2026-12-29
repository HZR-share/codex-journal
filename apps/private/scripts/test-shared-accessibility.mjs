import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createElement as h} from 'react';
import {renderToStaticMarkup as render} from 'react-dom/server';
import {createRequire} from 'node:module';
import fs from 'node:fs';
const output=process.cwd()+'/outputs/shared-accessibility.cjs';
await build({stdin:{contents:"export * from './components/journal-shared';",resolveDir:process.cwd()},bundle:true,outfile:output,format:'cjs',platform:'node',external:['react','react-dom','react/jsx-runtime'],logLevel:'silent'});
try {
 const ui=createRequire(import.meta.url)(output);
 const sparse=['2026-12-01','2026-12-03','2026-12-05'].map(day=>({day,tokens:1}));
 for(const [key,d] of [['ArrowLeft',3],['ArrowRight',5],['Home',1],['End',5]])
  assert.equal(ui.adjacentUsageDay(sparse,'2026-12-04',key),'2026-12-0'+d);
 assert.equal(ui.adjacentUsageDay(sparse,'2026-12-01','ArrowLeft'),undefined);
 assert.equal(ui.adjacentUsageDay(sparse,'2026-12-05','ArrowRight'),undefined);
 // Centering uses distance. Keyboard navigation always uses the requested direction.
 const uneven=[1,3,8].map(n=>({day:'2026-12-0'+n,tokens:1}));
 for(const n of [4,7]){
  const selected='2026-12-0'+n;
  assert.equal(ui.nearestUsageIndex(uneven,selected),n===4?1:2);
  assert.equal(ui.adjacentUsageDay(uneven,selected,'ArrowLeft'),'2026-12-03');
  assert.equal(ui.adjacentUsageDay(uneven,selected,'ArrowRight'),'2026-12-08');
 }
 assert.equal(ui.adjacentUsageDay(uneven,'2026-12-03','ArrowLeft'),'2026-12-01');
 assert.equal(ui.adjacentUsageDay(uneven,'2026-12-03','ArrowRight'),'2026-12-08');
 for(const key of ['ArrowLeft','ArrowRight','Home','End'])
  assert.equal(ui.adjacentUsageDay([],'2026-12-04',key),undefined);
 const saved={from:'2027-01-25',to:'2027-01-31',offset:30,project:'p',source:'all'};
 for (const [preset,from] of [['7d','2027-01-26'],['30d','2027-01-03'],['month','2027-02-01']])
  assert.deepEqual(ui.resolveUsageRange({...saved,preset},'2027-02-01'),{...saved,preset,from,to:'2027-02-01',offset:0});
 const custom={...saved,preset:'custom'};
 assert.equal(ui.resolveUsageRange(custom,'2027-02-01'),custom);
 const history=render(h(ui.ActivityPanel,{points:[{day:'2026-12-31',tokens:400}],coverage:[{start:'2026-10-19',end:'2027-01-10'}],year:2027,years:[2026,2027],today:'2027-01-10',selected:'2027-01-10',extent:'all',onExtentChange(){},onSelect(){},onYear(){}}));
 assert.match(history,/data-day="2026-10-19"/);assert.match(history,/data-day="2027-01-10"/);
 const december=history.match(/<button[^>]+data-day="2026-12-31"[^>]*>/)?.[0];assert.ok(december);assert.ok(!/\sdisabled(?:=|\s|>)/.test(december));
 const month=render(h(ui.MonthCalendar,{date:'2024-02-29',today:'2026-11-05',points:[],coverage:[],noteDays:['2024-02-29'],onSelect(){},onDetail(){}}));
 assert.equal((month.match(/tabindex="0"/g)||[]).length,1);assert.match(month,/aria-pressed="true"/);assert.match(month,/PageUp\/PageDown/);assert.match(month,/2024-02-29 暂无记录，有手记/);
 const stats=render(h(ui.OverviewStats,{scope:'当前时段',tokens:10,activeDays:1,tasks:1,projects:1,isCovered:true,coverageState:'partial'}));assert.ok(!stats.includes('部分覆盖'));assert.match(stats,/活动单元/);assert.ok(!stats.includes('overview-scope'));
 // Drive animation frames directly to check easing, interruption and reduced motion.
 const originalWindow=globalThis.window,originalRaf=globalThis.requestAnimationFrame,originalCancel=globalThis.cancelAnimationFrame,originalMatrix=globalThis.DOMMatrixReadOnly;
 try {
  let reduce=false,frames=new Map(),frameId=0,done=0;
  globalThis.window={matchMedia:()=>({matches:reduce})};
  globalThis.requestAnimationFrame=callback=>{frames.set(++frameId,callback);return frameId;};
  globalThis.cancelAnimationFrame=id=>frames.delete(id);
  const classes=new Set(),node={scrollLeft:0,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)},scrollTo:({left})=>{node.scrollLeft=left;}};
  const step=time=>{const [id,callback]=frames.entries().next().value;frames.delete(id);callback(time);};
  let start=performance.now();ui.animateTimelineScroll(node,72,()=>done++);
  assert.equal(done,0);assert.equal(node.scrollLeft,0);step(start+80);const first=node.scrollLeft;step(start+160);const second=node.scrollLeft;
  assert.ok(first>0&&second>first&&second-first<first,'motion decelerates nonlinearly');assert.equal(done,0);
  step(start+1000);assert.equal(node.scrollLeft,72);assert.equal(done,1);assert.equal(classes.size,0);
  const cancel=ui.animateTimelineScroll(node,144,()=>done++);cancel();assert.equal(frames.size,0);assert.equal(node.scrollLeft,72);assert.equal(done,1);
  start=performance.now();ui.animateTimelineScroll(node,0,()=>done++);step(start+1000);assert.equal(node.scrollLeft,0);assert.equal(done,2);
  reduce=true;ui.animateTimelineScroll(node,144,()=>done++);assert.equal(node.scrollLeft,144);assert.equal(done,3);assert.equal(frames.size,0);
  reduce=false;let keyframes,options,nativeAnimation,writes=0;
  node.scrollTo=({left})=>{writes++;node.scrollLeft=left;};
  node.querySelector=()=>({animate:(keys,config)=>{keyframes=keys;options=config;return nativeAnimation={onfinish:null,cancel(){this.cancelled=true;}};}});
  globalThis.window.getComputedStyle=()=>({transform:'matrix(1,0,0,1,36,0)'});
  globalThis.DOMMatrixReadOnly=class {constructor(){this.m41=36;}};
  const completeCancel=ui.animateTimelineScroll(node,216,()=>done++);
  assert.equal(writes,1);assert.equal(frames.size,0);assert.equal(done,3);assert.match(keyframes[0].transform,/72px/);assert.match(options.easing,/cubic-bezier/);
  nativeAnimation.onfinish();assert.equal(done,4);completeCancel();assert.equal(writes,1);
  const interruptNative=ui.animateTimelineScroll(node,288,()=>done++);interruptNative();
  assert.equal(node.scrollLeft,252,'interruption preserves the visible position');assert.equal(done,4);assert.equal(nativeAnimation.cancelled,true);assert.equal(classes.size,0);
 } finally {
  if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;
  if(originalRaf===undefined)delete globalThis.requestAnimationFrame;else globalThis.requestAnimationFrame=originalRaf;
  if(originalMatrix===undefined)delete globalThis.DOMMatrixReadOnly;else globalThis.DOMMatrixReadOnly=originalMatrix;
  if(originalCancel===undefined)delete globalThis.cancelAnimationFrame;else globalThis.cancelAnimationFrame=originalCancel;
 }
 const usagePoints=[{day:'2025-01-01',tokens:10},{day:'2026-11-10',tokens:20},{day:'2026-11-10',tokens:5},{day:'2026-11-09',tokens:0},{day:'2026-11-11',tokens:40}];
 const active=ui.activeUsageDays(usagePoints,'2026-11-10');
 assert.deepEqual(active,[{day:'2025-01-01',tokens:10},{day:'2026-11-10',tokens:25}]);
 assert.equal(ui.nearestUsageIndex(active,'2024-01-01'),0);assert.equal(ui.nearestUsageIndex(active,'2026-11-09'),1);assert.equal(ui.nearestUsageIndex(active,'2027-01-01'),1);
 assert.equal(ui.nearestUsageIndex([{day:'2026-11-01',tokens:1},{day:'2026-11-03',tokens:1}],'2026-11-02'),0);
 const timeline=render(h(ui.ActivityPanel,{points:[{day:'2026-11-10',tokens:25}],trendPoints:usagePoints,coverage:[],year:2026,years:[2025,2026],today:'2026-11-10',selected:'2026-11-10',extent:'year',onExtentChange(){},onSelect(){},onYear(){}}));
 assert.match(timeline,/data-trend-day="2025-01-01"/);assert.match(timeline,/data-trend-day="2026-11-10"/);
 assert.ok(!timeline.includes('data-trend-day="2026-11-11"'));assert.ok(!timeline.includes('data-trend-day="2026-11-09"'));assert.ok(!timeline.includes('截至所选日的14天'));
 assert.match(render(h(ui.DailyTokenChart,{points:[],selected:'2026-11-10',onSelect(){}})),/暂无有用量的日期/);
 const usageDays=[{day:'2026-01-01',tokens:120,input:100,output:20,cached:50,reasoning:10},{day:'2026-01-03',tokens:0,input:0,output:0,cached:0,reasoning:0}];
 const dashboardSummary=ui.summarizeUsage(usageDays);assert.equal(dashboardSummary.tokens,120);assert.equal(dashboardSummary.cacheRate,50);assert.equal(dashboardSummary.activeDays,1);assert.equal(dashboardSummary.average,120);
 assert.equal(ui.summarizeUsage([...usageDays,{day:'2026-01-04',tokens:10,input:10,output:0,cached:null,reasoning:null}]).cached,null);
 assert.deepEqual(ui.usageRange('7d','2026-01-03'),{from:'2025-12-28',to:'2026-01-03'});assert.deepEqual(ui.usageRange('month','2024-02-29'),{from:'2024-02-01',to:'2024-02-29'});
 assert.deepEqual(ui.usageTrend(usageDays).points.map(p=>p.tokens),[120,0,0]);assert.equal(ui.usageTrend(usageDays).points.at(-1).cumulative,120);
 assert.equal(ui.usageTrend([{...usageDays[0],day:'2023-01-01'},{...usageDays[0],day:'2026-01-01'}]).grain,'month');
 const dashboard=render(h(ui.UsageDashboard,{days:usageDays}));assert.doesNotMatch(dashboard,/用量构成/);assert.match(dashboard,/每日记录/);assert.match(dashboard,/50.0%/);assert.ok(!dashboard.includes('模型用量'));
 assert.doesNotMatch(dashboard,/总用量 ÷ 活跃天数|未同步/);
 assert.deepEqual(ui.modelShares([{name:'A',total:50},{name:'B',total:15},{name:'A',total:10}],100),
  [{name:'A',total:60,percent:60},{name:'未分模型',total:25,percent:25},{name:'B',total:15,percent:15}]);
 assert.deepEqual(ui.modelShares([],0),[]);
 assert.deepEqual(ui.modelShares([{name:'A',total:150}],100),[]);
 const incomplete=render(h(ui.UsageDashboard,{days:[{...usageDays[0],reasoning:null}],models:[]}));
 assert.match(incomplete,/模型用量占比/);assert.doesNotMatch(incomplete,/未同步|明细不全|推理输出|推理明细/);assert.doesNotMatch(dashboard,/推理输出/);assert.match(dashboard,/缓存命中率/);
 const unpricedDashboard=render(h(ui.UsageDashboard,{days:usageDays,fee:{usdPico:'0',cnyPico:'0',pricedTokens:0,unpricedTokens:120,cnyTokens:0}}));assert.ok(!unpricedDashboard.includes('$0.00'));assert.ok(!unpricedDashboard.includes('未计价用量'));
 assert.doesNotMatch(unpricedDashboard,/未计价/);
 assert.doesNotMatch(unpricedDashboard,/缺汇率|待汇率|未定价/);
 assert.match(render(h(ui.UsageDashboard,{days:[],loading:false})),/所选范围暂无用量/);
 const picker=render(h(ui.JournalDatePicker,{value:'2024-02-29',today:'2026-11-11',onChange(){},label:'开始日期'}));
 assert.match(picker,/aria-haspopup="dialog"/);assert.match(picker,/2024 \/ 02 \/ 29/);assert.ok(!picker.includes('type="date"'));
 assert.equal(ui.calendarSelectionDay(new Date(2024,1,29,12)),'2024-02-29');
 const activityMarkup=render(h(ui.ActivityPanel,{points:[],coverage:[],year:2026,years:[2026],today:'2026-11-11',selected:'2026-11-10',extent:'year',onSelect(){},onYear(){},onExtentChange(){}}));
 assert.match(activityMarkup,/daily-toolbar[\s\S]*回到今天[\s\S]*daily-trend-card/);assert.equal((activityMarkup.match(/class="[^"]*jump-today/g)||[]).length,1);
 const css=fs.readFileSync('app/globals.css','utf8'),pub=fs.readFileSync('../public/app/public.css','utf8');
 assert.ok(!/repeat\(7,6px\)/.test(css));assert.ok(!pub.includes('overflow:hidden'));assert.ok(!pub.includes('.stat-number'));
 console.log('PASS: compositor animation, deferred completion, continuous interruption; nonlinear animation, interruption, reduced motion; all-history timeline, active dates only, nearest-day boundaries and empty state; cross-year heatmap selection, calendar single Tab/selection/leap day, coverage semantics, shared density and natural public analysis scrolling');
}finally{fs.rmSync(output,{force:true});}
