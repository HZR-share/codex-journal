// Identifiers are used only in memory to deduplicate counts; the result contains
// dates and aggregate counts only.
export type RecentCountRow={day:string;thread:string;project:string};
const dayMs=86400000;
const ordinal=(day:string)=>Math.floor(Date.parse(day+'T00:00:00Z')/dayMs);
const dayKey=(n:number)=>new Date(n*dayMs).toISOString().slice(0,10);
export function recentPeriodCounts(rows:RecentCountRow[],today:string){
 if(!rows.length)return [];
 const ordered=rows.some((row,i)=>i>0&&rows[i-1].day>row.day)
  ? rows.slice().sort((a,b)=>a.day.localeCompare(b.day)) : rows;
 const last=ordinal(today),first=Math.max(ordinal(ordered[0].day),last-7999);
 if(first>last)return [];
 const tasks=new Map<string,number>(),projects=new Map<string,number>();
 const increment=(map:Map<string,number>,key:string,delta:number)=>{if(!key)return;const n=(map.get(key)||0)+delta;if(n)map.set(key,n);else map.delete(key);};
 let left=0,right=0;const result:{key:string;tasks:number;projects:number}[]=[];
 for(let day=first;day<=last;day++){
  const current=dayKey(day);
  while(right<ordered.length&&ordered[right].day<=current){const r=ordered[right++];increment(tasks,r.thread,1);increment(projects,r.project,1);}
  const weekday=(new Date(day*dayMs).getUTCDay()+6)%7,start=dayKey(day-weekday-77);
  while(left<right&&ordered[left].day<start){const r=ordered[left++];increment(tasks,r.thread,-1);increment(projects,r.project,-1);}
  result.push({key:'recent:'+current,tasks:tasks.size,projects:projects.size});
 }
 return result;
}

// Input is grouped by date, task and effective project in the private database.
// Never attach identities (including the internal sets) to the public result.
export type CalendarActivityRow=RecentCountRow & {tokens:number};
const counters=()=>({tasks:new Set<string>(),projects:new Set<string>()});
type Counters=ReturnType<typeof counters>;
const counts=(c:Counters)=>({tasks:c.tasks.size,projects:c.projects.size});

export function calendarActivity(rows:CalendarActivityRow[]){
 const days=[];
 const totals=counters();
 const periods:{key:string;tasks:number;projects:number}[]=[];
 let tasksIncomplete=false,projectsIncomplete=false;
 // Keep only the currently open month, week and year while scanning by date.
 function period(){
  let key='',active=counters();
  function flush(){if(key)periods.push({key,...counts(active)});}
  return {
   forKey(next:string){
    if(next!==key){flush();key=next;active=counters();}
    return active;
   },
   flush,
  };
 }
 const month=period(),week=period(),year=period();
 for(let i=0;i<rows.length;){
  const day=rows[i].day,number=ordinal(day);
  const monday=dayKey(number-(new Date(number*dayMs).getUTCDay()+6)%7);
  const daily=counters();
  const groups=[daily,totals,month.forKey('month:'+day.slice(0,7)),week.forKey('week:'+monday),year.forKey('year:'+day.slice(0,4))];
  let tokens=0,noTask=false,noProject=false;
  while(i<rows.length&&rows[i].day===day){
   const row=rows[i++];
   tokens+=row.tokens;
   if(row.tokens>0){
    if(!row.thread)noTask=true;
    if(!row.project)noProject=true;
   }
   for(const group of groups){
    if(row.thread)group.tasks.add(row.thread);
    if(row.project)group.projects.add(row.project);
   }
  }
  tasksIncomplete ||= noTask;
  projectsIncomplete ||= noProject;
  days.push({day,tokens,...counts(daily),tasksIncomplete:noTask,projectsIncomplete:noProject});
 }
 month.flush();week.flush();year.flush();
 periods.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
 return {days,periods,totals:{...counts(totals),tasksIncomplete,projectsIncomplete}};
}
