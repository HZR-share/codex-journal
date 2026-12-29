import assert from 'node:assert/strict';
import {calendarActivity,recentPeriodCounts} from '../lib/public-recent.ts';

import {DatabaseSync} from 'node:sqlite';

const rows=[
 {day:'2025-10-19',thread:'private-A',project:'private-3'},
 {day:'2025-10-20',thread:'private-B',project:'private-1'},
 {day:'2025-12-31',thread:'private-B',project:'private-1'},
 {day:'2026-01-04',thread:'private-C',project:'private-1'},
 {day:'2026-01-05',thread:'private-D',project:'private-2'},
 {day:'2026-01-05',thread:'',project:''}
];
const result=recentPeriodCounts(rows,'2026-01-05');
assert.deepEqual(result.find(r=>r.key==='recent:2026-01-04'),{key:'recent:2026-01-04',tasks:3,projects:2});
assert.deepEqual(result.at(-1),{key:'recent:2026-01-05',tasks:3,projects:2},'The 12-week window crosses years and deduplicates repeated identities');
assert.ok(!JSON.stringify(result).includes('private-'),'No task or project identifier may be published');
assert.deepEqual(recentPeriodCounts([],'2026-01-05'),[]);
const long=recentPeriodCounts([{day:'2000-01-01',thread:'private-old',project:'private-old'}],'2026-01-05');
assert.equal(long.length,8000);assert.equal(long.at(-1).tasks,0);
const later=recentPeriodCounts(rows,'2026-04-15');assert.equal(later.at(-1).tasks,0,'Counts expire as the window moves even if no new records arrive');
console.log('PASS: 12-week cross-year boundaries, distinct counts, anonymous rows, bounded output and privacy');

assert.deepEqual(recentPeriodCounts(rows.slice().reverse(),'2026-01-05'),result);
assert.deepEqual(calendarActivity([]),{days:[],periods:[],totals:{tasks:0,projects:0,tasksIncomplete:false,projectsIncomplete:false}});
const sql=new DatabaseSync(':memory:');
sql.exec('CREATE TABLE events(day TEXT,thread TEXT,project TEXT,tokens INTEGER)');
const insert=sql.prepare('INSERT INTO events VALUES(?,?,?,?)');
for(let i=0;i<4032;i++){
 const day=new Date(Date.UTC(2024,1,28)+(i%823)*86400000).toISOString().slice(0,10);
 insert.run(day,i%31?'private-task-'+(i%47):'',i%59?'private-project-'+(i%13):'',i%17);
}
insert.run('2026-12-31','','',0);
const grouped=sql.prepare('SELECT day,thread,project,sum(tokens) tokens FROM events GROUP BY day,thread,project ORDER BY day').all();
const actual=calendarActivity(grouped);
const counts="count(DISTINCT nullif(thread,'')) tasks,count(DISTINCT nullif(project,'')) projects";
const incomplete=",max(tokens>0 AND thread='') tasksIncomplete,max(tokens>0 AND project='') projectsIncomplete";
const asFlags=row=>({...row,tasksIncomplete:!!row.tasksIncomplete,projectsIncomplete:!!row.projectsIncomplete});
const expectedDays=sql.prepare('SELECT day,sum(tokens) tokens,'+counts+incomplete+' FROM events GROUP BY day ORDER BY day').all().map(asFlags);
const expectedTotals=asFlags(sql.prepare('SELECT '+counts+incomplete+' FROM events').get());
const expectedPeriods=[];
for(const [unit,key] of [['month','substr(day,1,7)'],['week',"date(day,'-'||((cast(strftime('%w',day) AS integer)+6)%7)||' days')"],['year','substr(day,1,4)']]){
 const groups=sql.prepare("SELECT '"+unit+":'||"+key+" key,"+counts+" FROM events GROUP BY key ORDER BY key").all();
 expectedPeriods.push(...groups.map(row=>({...row})));
}
assert.deepEqual(actual,{days:expectedDays,periods:expectedPeriods,totals:expectedTotals});
assert.doesNotMatch(JSON.stringify(actual),/private-|thread/);
assert.equal(actual.days.at(-1).tasksIncomplete,false,'Anonymous zero usage is not incomplete');
sql.close();
console.log('PASS: numeric-only daily, week, month, year and total projections match SQLite across leap and year boundaries');
