import assert from 'node:assert/strict';
for(const port of [5173,5174]) {
 for(const page of ['usage','journal']) {
  const response=await fetch(`http://127.0.0.1:${port}/?page=${page}&date=2026-11-10&view=day`);
  const html=await response.text();
  assert.equal(response.status,200);
  assert.equal(html.includes('class="usage-workspace"'),page==='usage');
  assert.equal(/class="[^"]*\bheatmap-card\b/.test(html),page==='journal');
  assert.ok(!html.includes('用量、构成与趋势，一处看清。'));
  assert.ok(!html.includes('未计价用量'));
  assert.ok(!html.includes('type="date"'));
  assert.match(html,/aria-haspopup="dialog"/);
  if(page==='journal') {
   assert.match(html,/daily-trend-card[\s\S]*?回到今天/);
   assert.ok(!html.match(/class="page-heading"[\s\S]*?<\/section>/)?.[0].includes('回到今天'));
   assert.match(html,/2026 \/ 11 \/ 10/);
  }
  console.log(`PASS: ${port} ${page} server-rendered initial page, shadcn dates, copy and today action`);
 }
}

// The initial HTML must already contain the selected panel before any API returns.
for(const [page,marker] of [
 ['billing','class="usage-dashboard billing-report"'],
 ['projects','placeholder="搜索项目名称或说明"'],
 ['public','<h1>设置</h1>'],
 ['settings','导出与备份'],
]){
 const response=await fetch('http://127.0.0.1:5173/?page='+page);
 const html=await response.text();
 assert.equal(response.status,200);
 assert.ok(html.includes(marker),page+' direct-entry content');
 if(page==='billing'){
  assert.match(html,/费用趋势<\/h2>/);
  assert.match(html,/aria-label="每日费用记录"/);
 }
}
