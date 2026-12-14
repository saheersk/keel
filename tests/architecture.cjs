// Run against the generated two-repository sample in docs/architecture-intelligence.md (with --lock-snapshot and --schema-catalog).
// An optional second map is a comparison: python -m tests.contract_sample DIR, then keel analyze DIR --base HEAD~1 --head HEAD --architecture.
const {chromium}=require("playwright");
const {pathToFileURL}=require("node:url");
const path=require("node:path");
const assert=require("node:assert/strict");
(async()=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL,args:["--enable-unsafe-swiftshader"]});
  try {
    const page=await browser.newPage({viewport:{width:1370,height:870}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const url=pathToFileURL(path.resolve(process.argv[2],"index.html"));
    await page.goto(url.href+"?architecture#Schema");
    const select=text=>page.locator(".topoDiagram button").filter({hasText:text}).first().click();
    const section=text=>page.locator(".topology>nav button").filter({hasText:text}).click();
    // the screen is styled: small icons, a header bar with the three modes, three columns around the selected resource
    const icons=await page.locator(".topology svg:not(.relBoard svg)").evaluateAll(els=>els.filter(e=>e.parentElement.closest(".topoDiagram")?e.parentElement!==e.closest(".topoDiagram"):true).map(e=>e.getBoundingClientRect().width));
    assert(icons.length&&Math.max(...icons)<=24,"icons are drawn small: "+Math.max(...icons));
    assert.equal(await page.locator(".topology>header").evaluate(el=>getComputedStyle(el).display),"grid");
    assert.equal(await page.locator(".archModes button").count(),4);
    assert.equal(await page.locator(".topoDiagram").evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length),3);
    await page.getByText("View all relationships",{exact:true}).click();
    // four foreign keys (one of them one-to-one) and one query join
    assert.equal(await page.locator(".relBoard path").count(),5);
    await page.getByText("View selected resource",{exact:true}).click();
    await select("Order changes");
    await select("shop.public.orders");
    assert.match(await page.innerText(".topoDiagram"),/handleOrders/);
    await section("Contracts");
    await section("Infrastructure");
    await section("Locks");
    assert.match(await page.innerText(".topoDiagram"),/830 ms/);
    await section("Organization");
    assert.match(await page.innerText(".topoDiagram"),/Cross-repository/);
    await page.locator(".topoBody>section:first-child button").filter({hasText:"dispatch"}).click();
    assert.equal(await page.locator(".archLink em.ok").innerText(),"Confirmed");
    // a migration that drops a table, and a finding on the selected resource
    await section("Schema");
    await page.locator(".topoBody>section:first-child button").filter({hasText:"public.audit_log"}).click();
    assert.match(await page.innerText(".topoDiagram article"),/Dropped · orders\/migrations\/V10__cleanup.sql:2/);
    await page.locator(".topoBody>section:first-child button").filter({hasText:"public.payments"}).click();
    assert.match(await page.innerText(".topoDiagram article"),/Foreign key with no index on order_id/);
    await section("Messaging");
    await page.locator(".topoBody>section:first-child button").filter({hasText:/^payments\.DLT/}).click();
    assert.match(await page.innerText(".topoDiagram article"),/Dead-letter messages are never read/);
    // everything is Community, and Portfolio lists the findings
    await page.locator(".archModes [data-mode=Portfolio]").click();
    assert.doesNotMatch(await page.innerText(".topology"),/Enterprise|Preview/);
    const rows=page.locator(".archReview").first().locator(":scope > button");
    assert.equal(await rows.count(),6);
    await page.locator(".reportFilters button").filter({hasText:"Schema"}).click();
    assert.equal(await rows.count(),4);
    await page.locator(".reportFilters button").filter({hasText:"Messaging"}).click();
    assert.equal(await rows.count(),2);
    await rows.first().click();
    await page.locator(".archTitle [aria-label=Back]").click();
    assert.equal(await page.locator('[data-mode="Portfolio"]').getAttribute('aria-pressed'),'true');
    await page.locator(".archModes [data-mode=Architecture]").click();
    for(const width of [1024,390]){
      await page.setViewportSize({width,height:800});
      assert(await page.locator(".topology").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert(await page.locator(".topology>header").evaluate(el=>[...el.children].every(c=>c.getBoundingClientRect().right<=innerWidth+1)),"header fits at "+width);
    }
    // Exercise the same watch-list interactions without bundling customer project data.
    await page.evaluate(()=>{
      const route=KEEL.nodes.find(n=>n.kind==='endpoint');
      const table={id:'test:orders',kind:'table',name:'orders'};
      window.keel.byId.set(table.id,table);
      KEEL.runtime={routes:[{id:route.id,count:3,failed:0,writeAttempts:{[table.id]:2},unresolvedWrites:1}]};
      KEEL.architecture.journeys=[{name:'Order lookup',matches:1,id:route.id,tables:[]},
        {name:'Match needed',endpoint:'/orders',matches:2}];
    });
    await page.locator('[data-mode=Insights]').click();
    await page.locator('.insTabs button').filter({hasText:'Operations'}).click();
    assert.match(await page.innerText('.insMain'),/Observed requests/);
    await page.locator('.insTabs button').filter({hasText:'Executive'}).click();
    assert.equal(await page.locator('.insKPIs strong').count(),4);
    await page.locator('[data-mode=Business]').click();
    assert.match(await page.innerText('.journeyLayout article'),/Order lookup/);
    assert.match(await page.innerText('.traceEvidence'),/2 attempts · Outside prediction/);
    assert.match(await page.innerText('.traceEvidence'),/without a unique table match: 1/);
    await page.evaluate(()=>{
      KEEL.runtime.routes[0].writeAttempts['test:orders']=3;
      window.dispatchEvent(new Event('keel:activity'));
    });
    assert.match(await page.innerText('.traceEvidence'),/3 attempts/);
    await page.locator('.journeyChoices button').last().click();
    assert.match(await page.innerText('.journeyLayout article'),/More than one endpoint/);
    await page.locator('.archTools button').first().click();
    assert(await page.locator('.archReport').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    if(process.argv[3]){
      // a comparison: the PR map lists breaking and risky changes, the focus card marks changed columns
      await page.setViewportSize({width:1370,height:870});
      await page.goto(pathToFileURL(path.resolve(process.argv[3],"index.html")).href);
      // a comparison opens on the change screen: its verdict counts the breaking changes, and it gets out of the way
      const home=page.locator("#changeHome");
      await home.locator(".ch-verdict").waitFor();
      assert.match(await home.locator(".ch-verdict").innerText(),/High risk/i);
      assert.match(await home.innerText(),/Breaking:/);
      await home.locator("[data-act=close]").click();
      await home.waitFor({state:"hidden"});
      const card=page.locator(".imCard[data-im=contracts]");
      await card.waitFor();
      assert.equal(await card.getAttribute("open"),"");
      assert.match(await card.locator("summary").innerText(),/17 breaking changes · 4 risky/);
      assert.equal(await card.locator(".imContract.breaking").count(),17);
      assert.equal(await card.locator(".imContract.risky").count(),4);
      assert.match(await page.innerText(".im-risk"),/17 breaking contract or schema changes/);
      await card.locator(".imContract").filter({hasText:"Column dropped while code still uses it"}).getByText("Show in architecture").click();
      await page.locator(".topology h2").filter({hasText:/^orders$/}).waitFor();
      const focus=page.locator(".topoDiagram article");
      assert.match(await focus.innerText(),/Changed since HEAD~1/);
      assert.equal(await focus.locator(".archFields div.removed").count(),2);
      assert.equal(await focus.locator(".archFields div.added").count(),2);
      assert.match(await focus.locator("p.archNote.breaking").first().innerText(),/Used by totals \(report.py:2\)/);
      await page.locator(".archModes [data-mode=Portfolio]").click();
      const changes=page.locator(".archReview").first();
      assert.match(await changes.locator("h2").innerText(),/Changes since HEAD~1/);
      assert.equal(await changes.locator("button.breaking").count(),12);
      await changes.getByText("Show more changes").click();
      assert.equal(await changes.locator("button.breaking,button.risky").count(),21);
      assert.equal(await changes.locator("button:disabled").count(),3);  // removed operations have nothing left to open
      await page.locator('[data-mode=Insights]').click();
      await page.locator('.insTabs button').filter({hasText:'Review'}).click();
      assert.match(await page.innerText('.insMain'),/21 API, migration or messaging risks/);
      assert.equal(await page.locator('.insCard').filter({hasText:'Compatibility checks'}).locator('details').count(),21);
      assert.deepEqual(errors,[]);
    }
    console.log("Architecture checks passed");
  }finally{await browser.close()}
})();
