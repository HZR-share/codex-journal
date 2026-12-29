import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:['lib/report-export.ts'],bundle:true,platform:'browser',format:'esm',write:false});
const {downloadReport}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
let file=null;
globalThis.document={createElement:()=>({click(){}})};
URL.createObjectURL=blob=>{file=blob;return 'blob:test';};
const filters={source:'all',from:'',to:'2026-12-12',project:'',model:''};
const hash='a'.repeat(64);
const first={tasks:[{thread:'a',id:'1'}],nextOffset:1,snapshot:hash,revision:4,liveFx:{rate:'7.1'}};
const second={...first,tasks:[{thread:'b',id:'2'}],nextOffset:null};
for(const kind of ['usage','billing']){
 const total=kind==='usage'?{summary:{tasks:2}}:{taskCount:2};
 const run=async(a={},b={})=>{
  file=null;
  const responses=[{...first,...total,...a},{...second,...total,...b}];
  globalThis.fetch=async url=>{
   const q=new URL(url,'http://localhost').searchParams;
   assert.equal(q.get('export'),'1');
   assert.equal(q.get('offset'),String(2-responses.length));
   if(responses.length===1)assert.equal(q.get('snapshot'),hash);
   return Response.json(responses.shift());
  };
  await downloadReport(kind,filters);
  return JSON.parse(await file.text());
 };
 const complete=await run();
 assert.equal(complete.nextOffset,null);
 assert.equal(complete.tasks.length,2);
 for(const [a,b] of [
  [{nextOffset:0},{}],[{nextOffset:null},{}],[{snapshot:''},{}],
  [{},{snapshot:'b'.repeat(64)}],[{},{tasks:[]}],[{},{tasks:first.tasks}],
  [{},{nextOffset:1}],[{},{nextOffset:2}],
  ...(kind==='billing'?[[{},{revision:5}],[{},{liveFx:{rate:'7.2'}}]]:[]),
 ]){
  await assert.rejects(()=>run(a,b),/重新导出/);
  assert.equal(file,null);
 }
 // Non-JSON gateway errors (e.g. 502 HTML) should surface a clean localized error.
 globalThis.fetch=async()=>new Response('<html>502 Bad Gateway</html>',{status:502,headers:{'content-type':'text/html'}});
 await assert.rejects(()=>downloadReport(kind,filters),/导出失败，请重试/);
}
console.log('PASS: complete export, offsets, count, unique rows, fingerprints, price, FX, and non-JSON gateway error handling');
