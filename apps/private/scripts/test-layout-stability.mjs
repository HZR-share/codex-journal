import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const sizes = [[1440,900],[2560,1600],[2880,1800],[390,844]];
const sites = [
    {kind:'private',port:process.env.PRIVATE_PORT||5173,pages:[
        ['','探索总览','.note-title'],
        ['usage','用量与费用','.usage-dashboard svg[role=slider]'],
        ['billing','费用明细','.billing-report svg[role=slider]'],
        ['projects','项目总览','.catalog-table tbody tr'],
        ['settings','设置','.catalog-setting-state'],
    ]},
    {kind:'public',port:process.env.PUBLIC_PORT||5174,pages:[
        ['','探索总览','.note-title'],
        ['usage','用量与费用','.usage-dashboard svg[role=slider]'],
    ]},
];

const browser = await chromium.launch({channel:'msedge'});
const failures = [];

async function assertInitialScroll(page) {
    const positions = await page.evaluate(() => {
        const timeline = document.querySelector('.daily-timeline-scroll');
        const heat = document.querySelector('.activity-heat-scroll');
        const week = heat.querySelectorAll('.activity-week')[Number(heat.dataset.selectedIndex)];
        const heatTarget = week.getBoundingClientRect().left - heat.getBoundingClientRect().left
            + heat.scrollLeft - (heat.clientWidth - week.clientWidth) / 2;
        const clamp = (node, left) => Math.max(0, Math.min(left, node.scrollWidth - node.clientWidth));
        return [
            {actual:timeline.scrollLeft,desired:clamp(timeline,(Number(timeline.dataset.selectedIndex)+.5)*timeline.querySelector('[data-trend-day]').getBoundingClientRect().width-timeline.clientWidth/2)},
            {actual:heat.scrollLeft,desired:clamp(heat,heatTarget)},
        ];
    });
    for (const position of positions) assert.ok(Math.abs(position.actual-position.desired)<=1,JSON.stringify(position));
}
try {
    for (const {kind,port,pages:routes} of sites) {
        const base = 'http://127.0.0.1:'+port;
        const date = process.env.JOURNAL_QA_DATE || new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
        // Derive the expected state from the isolated D1 fixture rather than
        // assuming a note is already available just after local midnight.
        const expected = await fetch(base+'/api/notes?day='+encodeURIComponent(date));
        assert.equal(expected.status,kind==='public'?410:200);
        const reading = kind==='public'?{day:date}:await expected.json();
        assert.equal(reading.day,date);
        const populated = !!reading.note?.body;
        const pages = routes.map(([route,title,selector]) =>
            [route,title,kind==='public'&&!route?'.model-usage':route || populated ? selector : 'div.empty-note']);
        const pageUrl = route => {
            const url = new URL(base+'/');
            if(route)url.searchParams.set('page',route);
            if(process.env.JOURNAL_QA_DATE)url.searchParams.set('date',date);
            return url.href;
        };
        for (const [width,height] of sizes) {
            const context = await browser.newContext({viewport:{width,height},timezoneId:'Asia/Hong_Kong'});
            try {
                await context.addInitScript(() => {
                    window.journalShifts=[];
                    window.journalObserver=new PerformanceObserver(list => {
                        for (const entry of list.getEntries()) {
                            window.journalShifts.push({
                                value:entry.value,
                                hadRecentInput:entry.hadRecentInput,
                                sources:entry.sources.map(source => (source.node?.className||source.node?.nodeName||'').toString()),
                            });
                        }
                    });
                    window.journalObserver.observe({type:'layout-shift',buffered:true});
                });
                const page = await context.newPage();
                const requests = [], errors = [];
                page.on('request',req => { if (new URL(req.url()).pathname.startsWith('/api/')) requests.push(req.url()); });
                page.on('pageerror',error => errors.push(error.message));

                const sample = async (label) => {
                    await page.waitForTimeout(550);
                    if(kind==='public'){
                        const visible=await page.locator('body').innerText();
                        assert.doesNotMatch(visible,/价格与汇率|费用明细|所有项目/);
                        assert.match(visible,/预估费用/);
                        assert.doesNotMatch(visible,/预估费用（人民币）/);
                    }
                    const result = await page.evaluate(() => {
                        const shifts=window.journalShifts.splice(0).filter(e => !e.hadRecentInput);
                        return {cls:shifts.reduce((sum,e)=>sum+e.value,0),shifts,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight};
                    });
                    console.log(kind,width,height,label,result.cls.toFixed(6),result.scrollWidth,result.scrollHeight);
                    if (result.cls >= 0.005 || (width >= 2560 && (result.scrollHeight > height+1 || result.scrollWidth > width+1))) {
                        failures.push({kind,width,height,label,...result});
                    }
                };

                for (const [route,,selector] of pages) {
                    requests.length=0;
                    const response=await page.goto(pageUrl(route),{waitUntil:'domcontentloaded'});
                    assert.equal(response.status(),200);
                    await page.locator(selector).first().waitFor({timeout:10000});
                    await sample('load /'+route);
                    if (route==='usage' || route==='billing') {
                        const duplicate=requests.find(url=>/\/api\/(billing\?|usage\?|overview\?view=fee)/.test(url));
                        assert.equal(duplicate,undefined,'Fresh D1 reports should not be re-fetched on hydration');
                    }
                    if (!route) {
                        const html=await response.text();
                        assert.match(html,kind==='public'?/model-usage/:populated ? /class="note-title"/ : /<div class="empty-note"/,'Expected server-rendered reading state');
                        if(!populated)assert.doesNotMatch(html,/class="note-title"/);
                        if(kind==='public')assert.ok(!requests.some(url=>url.includes('/api/notes')));
                        assert.match(html,/data-selected-index="[1-9]\d*"/,'Server HTML contains chart positions');
                        if (kind==='public') assert.doesNotMatch(html,/每日手记|公开手记|Layout private sentinel|Layout private task|\/api\/publications/);
                        await assertInitialScroll(page);
                    }
                }

                const nav=page.locator('.sidebar nav:visible,.mobile-nav:visible');
                for (const [route,title,selector] of pages) {
                    // Focus first so the test measures the transition separately from browser scrolling.
                    const button=(route==='billing'?page:nav).getByRole('button',{name:title,exact:true});
                    await button.focus();
                    await page.evaluate(()=>window.journalShifts.splice(0));
                    await button.click();
                    await page.locator(selector+':visible').first().waitFor({timeout:10000});
                    await sample('switch /'+route);
                }
                assert.deepEqual(errors,[]);

                // Block the application bundle but keep styles and inline SSR scripts.
                const serverOnly = await context.newPage();
                await serverOnly.route('**/*', route =>
                    route.request().resourceType()==='script' ? route.abort() : route.continue());
                await serverOnly.goto(pageUrl(''),{waitUntil:'domcontentloaded'});
                await assertInitialScroll(serverOnly);
                await serverOnly.close();
            } catch(error) {
                failures.push({kind,width,height,error:error.stack});
            } finally {
                await context.close();
            }
        }
    }
} finally {
    await browser.close();
}
assert.deepEqual(failures,[]);
