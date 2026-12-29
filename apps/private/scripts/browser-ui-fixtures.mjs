import {addDays,daysBetween,readingNote} from '../lib/journal.ts';
function sampleDataset(today) {
 const projects = ['Codex 手账', '个人作品集', '日常探索', '工具箱'];
 const titles = ['打磨热力图与日历交互', '搭建首页布局', '整理项目结构', '尝试新的设计方向', '优化移动端体验', '完成数据同步流程', '研究组件与动效', '修复日期切换问题'];
 const events = []; let i = 0;
 for (const day of daysBetween(addDays(today, -210), today)) { const seed = Number(day.replaceAll('-', '')); if (seed % 7 === 1 || seed % 9 === 0) continue; for (let k = 0; k < 1 + seed % 4; k++) { const total = (seed % 17 + 2) * 5200 + k * 17000; const output = Math.round(total * .09); events.push({ id: 'demo-' + i++, day, occurred: day + 'T' + String(9 + k * 3).padStart(2, '0') + ':24:00+08:00', thread: day + '-' + k, title: titles[(seed + k) % titles.length], summary: '围绕页面结构、交互细节和实现方式进行了讨论，并推进了相关调整。', project: projects[(seed + k) % projects.length], model: k % 3 ? 'Codex' : 'Codex · 深度思考', input: total - output, output, cached: Math.round((total - output) * .72), reasoning: Math.round(output * .4), total }); } }
 const notes = daysBetween(addDays(today, -20), today).filter(d => events.some(e => e.day === d)).map((day, i) => ({ day, title: ['让想法慢慢长成了页面', '在细节里，找到更顺手的体验', '又向自己的小工具迈进一步'][i % 3], body: '今天和 Codex 一起推进了几个小任务。从布局到交互，逐步梳理了实现思路，也尝试让页面更清楚、更好用。\n\n一些细节还在打磨，留给明天继续探索。', source: 'ai', at: day + 'T19:00:00Z', version: 1, history: [] }));
 return { events, notes, devices: [], years: [...new Set(events.map(e => Number(e.day.slice(0, 4))))], schedule: { enabled: false, time: '03:00' } };
}
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
const dataset=sampleDataset(today);const names=[...new Set(dataset.events.map(e=>e.project))];
dataset.projects=names.map((name,i)=>({id:'project-'+i,name:'界面测试项目'+(i+1),description:'用于本地界面检查的示例项目。',pinned:0,color:i,total:dataset.events.filter(e=>e.project===name).reduce((s,e)=>s+e.total,0),tasks:4,last_active:today+'T09:00:00Z'}));
dataset.events.forEach(e=>{const i=names.indexOf(e.project);e.projectId=dataset.projects[i].id;e.project=dataset.projects[i].name;});
dataset.coverageApproximate=false;dataset.coverage=[{start:dataset.events[0].day,end:today}];dataset.devices=[{id:'fixture',name:'测试设备',synced_at:today+'T09:00:00Z',coverage_start:dataset.events[0].day,coverage_end:today}];
dataset.notes=dataset.notes.filter(n=>n.day!==today);dataset.notes.push({day:today,title:'在细节里，找到更顺手的体验',body:Array.from({length:35},(_,i)=>`第 ${i+1} 段：今天继续梳理页面结构与交互，记录探索中的收获。`).join('\n'),source:'manual',at:today+'T09:00:00Z',version:2,history:[{title:'初稿',body:'初稿内容。',source:'ai',at:today+'T08:00:00Z',version:1}]});
const totals=new Map();for(const e of dataset.events)totals.set(e.day,(totals.get(e.day)||0)+e.total);
const calendar={coverageApproximate:false,days:[...totals].map(([day,tokens])=>({day,tokens,tasks:3,projects:2,hours:Array.from({length:24},(_,i)=>i===10?tokens:0)})),coverage:dataset.coverage,periods:[{key:'month:'+today.slice(0,7),tasks:9,projects:4}]};
export {dataset,calendar,today};

// Model the same narrow GET responses as the reading routes.
export function readingFixture(url, kind, data=dataset) {
 if(kind==='public'){
  if(url.pathname!=='/api/calendar')throw new Error('Unexpected public request '+url.pathname);
  return undefined;
 }
 const day=url.searchParams.get('day');
 const view=url.searchParams.get('view');
 if(url.pathname==='/api/data' && url.searchParams.get('scope')==='home'){
  const {projects,devices,years,schedule,coverage}=data;
  return {projects,devices,years,schedule,coverage,models:[...new Set(data.events.map(e=>e.model))]};
 }
 if(url.pathname!=='/api/notes')return undefined;
 if(day){
  const note=data.notes.find(n=>n.day===day);
  if(view==='versions')return {day,note:note??null};
  const events=data.events.filter(e=>e.day===day);
  return {day,note:note?readingNote(note):null,hasActivity:!!events.length,projects:[...new Set(events.map(e=>e.project))].slice(0,4)};
 }
 if(view==='index'||view==='recent'){
  const sorted=data.notes.map(({day,title})=>({day,title})).sort((a,b)=>b.day.localeCompare(a.day));
  return {total:sorted.length,notes:view==='index'?sorted:sorted.slice(0,5)};
 }
}
