import assert from 'node:assert/strict';
const base='http://127.0.0.1:'+Number(process.env.PRIVATE_PORT||5173);
async function post(path,payload,extra={}){const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(payload)});const text=await r.text();let data;try{data=JSON.parse(text);}catch{data={error:text};}return{status:r.status,data};}
// Keep edit fixtures within the retained-detail window, not anonymized history.
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date(Date.now()-86400000));
const device={id:'test-device',name:'Local test',coverage_start:day,coverage_end:day};
const event={id:'test-canonical-response-'+day,day,occurred:day+'T09:00:00Z',thread:'test-thread-'+day,title:'本机验证任务',summary:'检查持久化和版本保护。'+Date.now(),project:'测试项目',model:'test',input:100,cached:60,output:10,reasoning:5,total:110};
for(let i=0;i<2;i++)assert.equal((await post('/api/sync',{events:[event],device,final:false})).status,200);
const ds=await(await fetch(base+'/api/data?year='+day.slice(0,4))).json();assert.equal(ds.events.filter(e=>e.thread===event.thread).reduce((s,e)=>s+e.total,0),110,'duplicate ingestion must not add tokens');
let n=ds.notes.find(n=>n.day===day);let v=n?.version||0;
const first=await post('/api/notes',{action:'save',day,version:v,title:'手动标题',body:'用户自己的文字。'});assert.equal(first.status,200);v=first.data.note.version;
const stale=await post('/api/notes',{action:'save',day,version:v-1,title:'旧版本',body:'不应覆盖'});assert.equal(stale.status,409);
const second=await post('/api/notes',{action:'save',day,version:v,title:'修改后的标题',body:'保留我的修改。'});assert.equal(second.status,200);v=second.data.note.version;
const call=async(name,args={})=>(await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})).data.result;
const pending=JSON.parse((await call('journal_pending')).content[0].text).days.find(d=>d.day===day);assert.ok(pending);
const draft=await call('journal_save_draft',{day,fingerprint:pending.fingerprint,expectedVersion:v,title:'新的 AI 标题',body:'今天围绕验证任务进行了检查。'});assert.ok(!draft.isError);n=JSON.parse(draft.content[0].text).note;assert.equal(n.title,'修改后的标题');assert.equal(n.candidate.title,'新的 AI 标题');
const adopted=await post('/api/notes',{action:'candidate',day,version:n.version});assert.equal(adopted.data.note.title,'新的 AI 标题');assert.equal(adopted.data.note.source,'ai');
const restored=await post('/api/notes',{action:'restore',day,version:adopted.data.note.version,target:first.data.note.version});assert.equal(restored.data.note.title,'手动标题');
assert.equal((await post('/api/sync',{events:[{...event,total:999}],device,final:false})).status,400);
const cross=await post('/api/notes',{action:'save',day,version:restored.data.note.version,title:'跨站',body:'禁止'},{Origin:'https://other.example'});assert.ok([400,403].includes(cross.status));
console.log('PASS: deduplication, persistence, stale-write rejection, manual-edit protection, AI candidate adoption, revision restore, CSRF, token validation.');
