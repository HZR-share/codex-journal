import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';

// 1. Fresh D1 migrations bootstrap (private & public).
const privSql = new DatabaseSync(':memory:');
const privMigrations = fs.readdirSync('drizzle').filter(f => f.endsWith('.sql')).sort();
assert.ok(privMigrations.length >= 10, 'Expected all private migrations');
for (const file of privMigrations) privSql.exec(fs.readFileSync(path.join('drizzle', file), 'utf8'));
const privTables = new Set(privSql.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
for (const table of ['events', 'notes', 'devices', 'settings', 'projects', 'project_sources', 'thread_projects', 'publications', 'calendar_publication', 'billing_revisions', 'billing_prices', 'billing_fx', 'project_name_history']) {
 assert.ok(privTables.has(table), `Missing private table: ${table}`);
}
const privIndexes = new Set(privSql.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => r.name));
for (const idx of ['events_day_idx', 'events_thread_totals_idx', 'events_model_day_source_idx', 'events_source_model_day_idx', 'events_occurred_id_idx', 'events_task_key_idx', 'thread_projects_project_idx']) {
 assert.ok(privIndexes.has(idx), `Missing private index: ${idx}`);
}

const pubDir = path.resolve('../public');
const pubSql = new DatabaseSync(':memory:');
const pubMigrations = fs.readdirSync(path.join(pubDir, 'drizzle')).filter(f => f.endsWith('.sql')).sort();
assert.ok(pubMigrations.length >= 5, 'Expected all public migrations');
for (const file of pubMigrations) pubSql.exec(fs.readFileSync(path.join(pubDir, 'drizzle', file), 'utf8'));
const pubTables = new Set(pubSql.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
for (const table of ['fx_cache', 'public_calendar', 'public_notes']) {
 assert.ok(pubTables.has(table), `Missing public table: ${table}`);
}

function wrapDb(sqlite) {
 return {
  prepare(query) {
   let args = [];
   const stmt = {
    bind(...v) { args = v; return stmt; },
    async first() { return sqlite.prepare(query).get(...args) || null; },
    async all() { return { results: sqlite.prepare(query).all(...args) }; },
    async run() { return { meta: { changes: Number(sqlite.prepare(query).run(...args).changes) } }; },
    async execInBatch() {
     return /^\s*(SELECT|WITH)\b/i.test(query) ? stmt.all() : stmt.run();
    },
   };
   return stmt;
  },
  async batch(stmts) {
   sqlite.exec('BEGIN');
   try {
    const out = [];
    for (const s of stmts) out.push(await s.execInBatch());
    sqlite.exec('COMMIT');
    return out;
   } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  },
 };
}

globalThis.__ossPrivEnv = {
 DB: wrapDb(privSql),
 PUBLIC_SITE_URL: ' https://usage.example.com/// ',
 PUBLIC_WRITE_KEY: '  pub-key-xyz \n ',
};
globalThis.__ossPubEnv = {
 DB: wrapDb(pubSql),
 PUBLIC_WRITE_KEY: 'pub-key-xyz  ',
};

const privBundle = await build({
 stdin: {
  contents: [
   'export {default as worker} from "./worker/index";',
   'export {deliverPublicPayload, normalizePublicSiteUrl} from "./lib/public-delivery";',
   'export {publicationState} from "./lib/publications";',
   'export {loadHomeMetadata, loadWorkspaceMetadata} from "./lib/projects";',
   'export {overviewReport, billingReport} from "./lib/billing-report";',
   'export {usageReport} from "./lib/usage-report";',
   'export {readDay} from "./lib/reading-day";',
   'export {pending} from "./lib/automation";',
  ].join('\n'),
  resolveDir: process.cwd(),
 },
 bundle: true, write: false, format: 'esm', platform: 'node',
 define: { 'import.meta.env.DEV': 'false' },
 plugins: [{
  name: 'stubs',
  setup(b) {
   b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf', namespace: 'cf' }));
   b.onLoad({ filter: /.*/, namespace: 'cf' }, () => ({ contents: 'export const env = globalThis.__ossPrivEnv;' }));
   b.onResolve({ filter: /^vinext\/server\/fetch-handler$/ }, () => ({ path: 'vinext', namespace: 'vinext' }));
   b.onLoad({ filter: /.*/, namespace: 'vinext' }, () => ({ contents: 'export default { async fetch(req) { return Response.json({ passed: new URL(req.url).pathname }); } };' }));
  },
 }],
});
const priv = await import('data:text/javascript;base64,' + Buffer.from(privBundle.outputFiles[0].text).toString('base64'));

const pubBundle = await build({
 stdin: {
  contents: [
   'export {POST as publishPOST} from "./app/api/calendar/publish/route";',
   'export {readCalendarSnapshot} from "./lib/public-calendar";',
  ].join('\n'),
  resolveDir: pubDir,
 },
 bundle: true, write: false, format: 'esm', platform: 'node',
 plugins: [{
  name: 'pub-cf',
  setup(b) {
   b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf', namespace: 'cf' }));
   b.onLoad({ filter: /.*/, namespace: 'cf' }, () => ({ contents: 'export const env = globalThis.__ossPubEnv;' }));
  },
 }],
});
const pub = await import('data:text/javascript;base64,' + Buffer.from(pubBundle.outputFiles[0].text).toString('base64'));

// 2. Empty DB zero-crash smoke test across private & public read paths.
const home = await priv.loadHomeMetadata();
assert.equal(home.detailsFrom, null);
assert.deepEqual(home.projects, []);
assert.deepEqual(home.years, []);
const ws = await priv.loadWorkspaceMetadata();
assert.deepEqual(ws.devices, []);
const ov = await priv.overviewReport(new URLSearchParams({ source: 'all' }), { preferCachedFx: true });
assert.equal(ov.payload.hasRecords, false);
assert.equal(ov.payload.tokens, 0);
const usage = await priv.usageReport(new URLSearchParams('view=report&source=all&offset=0'));
assert.equal(usage.summary.total, null);
assert.equal(usage.summary.days, 0);
const bill = await priv.billingReport(new URLSearchParams('source=all&offset=0'), { preferCachedFx: true });
assert.equal(bill.taskCount, 0);
assert.equal(bill.first, '');
const rd = await priv.readDay('2025-06-15');
assert.equal(rd.hasActivity, false);
assert.equal(rd.note, null);
const pubSnap = await pub.readCalendarSnapshot(globalThis.__ossPubEnv.DB);
assert.equal(pubSnap.version, 0);
assert.deepEqual(pubSnap.base.days, []);

// 3. Worker SYNC_API_TOKEN Bearer auth (exact + case-insensitive scheme, machine routes vs browser routes).
const ctx = { props: {} };
const protectedEnv = { ...globalThis.__ossPrivEnv, SYNC_API_TOKEN: '  secret-token-123  ' };
const machinePaths = ['/api/sync', '/api/sync/antigravity', '/api/automation', '/api/history', '/api/history/recover', '/api/schedule', '/mcp'];
for (const p of machinePaths) {
 const unauth = await priv.worker.fetch(new Request('https://journal.example.com' + p, { method: 'POST' }), protectedEnv, ctx);
 assert.equal(unauth.status, 401, `${p} must reject missing token`);
 assert.equal(unauth.headers.get('cache-control'), 'no-store');
 const bad = await priv.worker.fetch(new Request('https://journal.example.com' + p, { method: 'POST', headers: { Authorization: 'Bearer wrong' } }), protectedEnv, ctx);
 assert.equal(bad.status, 401, `${p} must reject wrong token`);
 for (const header of ['Bearer secret-token-123', 'bearer  secret-token-123 ']) {
  const ok = await priv.worker.fetch(new Request('https://journal.example.com' + p, { method: 'POST', headers: { Authorization: header } }), protectedEnv, ctx);
  assert.equal(ok.status, 200, `${p} must accept valid Bearer token (${header})`);
  assert.equal((await ok.json()).passed, p);
 }
}
for (const p of ['/', '/api/overview', '/api/notes', '/api/data?scope=home']) {
 const ok = await priv.worker.fetch(new Request('https://journal.example.com' + p), protectedEnv, ctx);
 assert.equal(ok.status, 200, `Browser route ${p} must remain reachable`);
}
// Without SYNC_API_TOKEN (local dev), /api/sync passes through cleanly.
const openRes = await priv.worker.fetch(new Request('http://127.0.0.1:5173/api/sync', { method: 'POST' }), globalThis.__ossPrivEnv, ctx);
assert.equal(openRes.status, 200);

// 4. Private -> Public publishing URL/secret normalization & end-to-end delivery.
assert.equal(priv.normalizePublicSiteUrl(' https://usage.example.com/// '), 'https://usage.example.com');
assert.equal(priv.normalizePublicSiteUrl('http://127.0.0.1:5174/'), 'http://127.0.0.1:5174');
assert.equal(priv.normalizePublicSiteUrl('http://usage.example.com'), '');
assert.equal((await priv.publicationState()).settings.url, 'https://usage.example.com');

const origFetch = globalThis.fetch;
let capturedUrl = '';
globalThis.fetch = async (url, init) => {
 capturedUrl = String(url);
 return pub.publishPOST(new Request(capturedUrl, { method: init.method, headers: init.headers, body: init.body }));
};
try {
 await priv.deliverPublicPayload('/api/calendar/publish', { version: 1, days: [], coverage: [] });
 assert.equal(capturedUrl, 'https://usage.example.com/api/calendar/publish');
 assert.equal((await pub.readCalendarSnapshot(globalThis.__ossPubEnv.DB)).version, 1);
 const send=(part,day)=>priv.deliverPublicPayload('/api/calendar/publish',{version:2,part:{index:part,count:2},days:[{day,tokens:42}],coverage:[]});
 await send(0,'2018-05-03');
 assert.equal((await pub.readCalendarSnapshot(globalThis.__ossPubEnv.DB)).version,1);
 await send(1,'2026-11-03');
 await send(1,'2026-11-03');
 assert.equal((await pub.readCalendarSnapshot(globalThis.__ossPubEnv.DB)).base.days.length,2);
 assert.equal((await pub.readCalendarSnapshot(globalThis.__ossPubEnv.DB,'2020-01-01')).base.days.length,1);
 await assert.rejects(()=>send(0,'2018-05-04'),/409/);
 // Wrong secret is rejected with 401.
 globalThis.__ossPrivEnv.PUBLIC_WRITE_KEY = 'wrong-key';
 await assert.rejects(() => priv.deliverPublicPayload('/api/calendar/publish', { version: 2, days: [], coverage: [] }), /401/);
} finally {
 globalThis.fetch = origFetch;
 privSql.close();
 pubSql.close();
}

console.log('PASS: OSS self-hosting migrations, empty-DB smoke, SYNC_API_TOKEN auth, and private->public publishing verified');

// Check a non-default build without rewriting the developer's working tree.
const alternate=await build({
 stdin:{contents:"export * from './lib/journal';export * from './lib/locale';export * from './lib/presentation';",resolveDir:process.cwd()},
 bundle:true,write:false,platform:'node',format:'esm',
 plugins:[{name:'preferences',setup(b){
  b.onLoad({filter:/preferences\.ts$/},()=>({contents:"export const language='en-US',currency='EUR',unitsPerUsd='0.92',timeZone='America/New_York';"}));
 }}]
});
const custom=await import('data:text/javascript;base64,'+Buffer.from(alternate.outputFiles[0].text).toString('base64'));
assert.equal(custom.dayKey(Date.parse('2026-03-08T04:05Z')),'2026-03-07');
assert.equal(custom.dayKey(Date.parse('2026-03-09T04:05Z')),'2026-03-09');
assert.equal(custom.addDays('2026-03-08',1),'2026-03-09');
assert.equal(custom.labelText('今天'),'Today');
assert.equal(custom.unit,'EUR ');
assert.equal(custom.modelAmount({usdPico:'1000000',cnyPico:null,tokens:1,unpricedTokens:0}),'920000');
assert.equal(custom.modelAmount({usdPico:'0',cnyPico:null,tokens:1,unpricedTokens:1}),null);
