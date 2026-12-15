// Run with Playwright installed and a generated shop map. No network requests.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const {pathToFileURL} = require("node:url");
const path = require("node:path");
const fs = require("node:fs");
(async () => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined, args:["--enable-unsafe-swiftshader"]});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const dir = path.resolve(process.argv[2]);
    const shots = process.argv[3];
    if (shots) fs.mkdirSync(shots,{recursive:true});
    const capture = async name => {
      await page.waitForTimeout(900);
      if (shots) await page.screenshot({path:path.join(shots,name+".png")});
    };
    await page.addInitScript(() => {
      localStorage.setItem("keel.view","game");
      localStorage.setItem("keel.introSeen","1");  // the first-run guide is checked by hand; keep it out of these clicks
      // Augment the small demo with a dense deployment and deterministic ownership.
      Object.defineProperty(window,"KEEL",{set(g) {
        g.servers=Array.from({length:40},(_,i)=>"billing-worker-"+i);
        g.merges=[{sha:"a".repeat(40),base:"b".repeat(40),key:"0123456789abcdef",branch:"feature/receipts",into:"main",pr:5,title:"Show receipt totals",author:"Demo developer",date:"2026-01-01T00:00:00Z",files:3,added:40,removed:2},
          {sha:"c".repeat(40),base:"d".repeat(40),key:"fedcba9876543210",branch:"feature/bulk-cancel",into:"main",pr:4,title:"Bulk cancel",author:"Demo developer",date:"2026-01-01T00:00:00Z",files:1,added:9,removed:1}];
        g.reviews=[...(g.reviews||[]),{key:"fedcba9876543210",base:"d".repeat(10),head:"c".repeat(10),merge:{pr:4,branch:"feature/bulk-cancel",into:"main"},
          risk:{level:"high",why:["a sign-in check was taken off 1 endpoint"],counts:{security:2,performance:1,reliability:0,untested:3}}}];
        for (const n of g.nodes) if (n.file) n.owners=[{name:"Demo developer",commits:2,last:"2026-01-01"}];
        Object.defineProperty(window,"KEEL",{value:g,writable:true});
      },configurable:true});
    });
    await page.goto(pathToFileURL(path.join(dir,"index.html")).href);
    await page.waitForSelector('body[data-view="3d"]');
    assert.equal(await page.locator('button[data-view=game]').count(),0);
    for (const view of ["map","3d","system"]) {
      await page.click('button[data-view="'+view+'"]');
      await page.waitForSelector('body[data-view="'+view+'"]');
      await capture(view);
    }
    assert(await page.locator(".sb-t").first().evaluate(el=>el.getScreenCTM().a >= .99));
    await page.click('[data-zoom=fit]');
    await page.click('[data-zoom=read]');
    await page.click('[data-box=api40]');
    assert(await page.locator(".sys-port").evaluate(el=>el.scrollTop>1000));
    await page.click('button[data-view=3d]'.replace("=3d",'="3d"'));
    // The rail is split like the workspaces: Explore tabs, then Review tabs.
    const rail=await page.evaluate(()=>[...document.querySelector('#tabs').children].map(e=>e.className==='railGroup'?'['+e.textContent+']':e.dataset.tab));
    assert.equal(rail[0],'[Explore]');
    assert(rail.indexOf('[Review]')>0 && rail.indexOf('[Review]')<rail.indexOf('issues'),rail.join(' '));
    assert.equal(await page.locator('#keelNotice').count(),0,'a complete map shows no Partial map notice');
    {
      // A map made without Node says so, and rail tips sit beside the rail instead of over the next tab.
      const partial=await browser.newPage({viewport:{width:1280,height:800}});
      partial.on("pageerror", e => errors.push(e.message));
      await partial.addInitScript(() => {
        localStorage.setItem("keel.introSeen","1");
        Object.defineProperty(window,"KEEL",{set(g){g.notices=["Node.js was not found."];Object.defineProperty(window,"KEEL",{value:g,writable:true})},configurable:true});
      });
      await partial.goto(pathToFileURL(path.join(dir,"index.html")).href+"?view=map");
      await partial.waitForSelector('#keelNotice');
      assert.match(await partial.textContent('#keelNotice'),/Partial map\. Node\.js was not found\./);
      await partial.hover('#tabs button[data-tab=brief]');
      await partial.waitForSelector('#controlHelp:not([hidden])');
      const tip=await partial.evaluate(()=>({left:document.querySelector('#controlHelp').getBoundingClientRect().left,rail:document.querySelector('#tabs').getBoundingClientRect().right,text:document.querySelector('#controlHelp').textContent}));
      assert(tip.left>=tip.rail-1,'rail tip covers the rail: '+JSON.stringify(tip));
      assert.match(tip.text,/summary/);
      await partial.click('#keelNotice button');
      assert.equal(await partial.locator('#keelNotice').count(),0);
      await partial.close();
    }
    await page.click('#moreTools');
    assert.equal(await page.getAttribute('#moreTools','aria-expanded'),'true');
    await page.click('#toolMenu [data-tool=focus]');
    assert(await page.locator('#toolMenu').isHidden());
    await page.mouse.move(820,440);
    await page.mouse.wheel(0,-450);
    await page.waitForTimeout(450);
    assert.equal(await page.evaluate(()=>keel.graph.camera().view.offsetX),0);
    assert(await page.locator('#floors .fl:visible').count()>=4);
    assert(await page.locator('#floors .fl').evaluateAll(els=>els.every(el=>{
      const box=el.getBoundingClientRect();
      return box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight;
    })));
    await page.keyboard.press("Escape");
    await page.click('[data-tab=evidence]');
    if (!(await page.evaluate(()=>KEEL.runtime?.routes.length))) {
      await page.waitForSelector('text=No traffic connected');
    } else {
      await page.locator('#list [data-dtab=load]:visible').first().click();
      await page.waitForSelector('#right .callout');
      console.log(await page.locator('#right .callout').first().innerText());
      await capture("runtime");
      await page.keyboard.press("Escape");
    }
    if (await page.locator("[data-tab=work]").count()) {
      await page.click("[data-tab=work]");
      await page.click(".chooseCards summary");
      await page.uncheck('[data-card="tests"]');
      assert.equal(await page.locator('.work [data-goto=tests]').count(),0);
      await page.check('[data-card="tests"]');
      const input = page.locator(".work article input").first();
      await input.fill("Orders");
      await input.press("Tab");
      await page.locator(".work article select").first().selectOption("Review");
      await page.selectOption("[data-filter=owners]", "Orders");
      assert.equal(await page.locator(".work article").count(), 1);
      assert.equal(await page.locator(".work article select").inputValue(), "Review");
      await capture("health");
    }
    await page.click('[data-tab=people]');
    await page.click('[data-author="Demo developer"]');
    for (const key of ["Owns","Touched","Untested API","Issues in their code"]) {
      const card = page.locator('[data-person-filter="'+key+'"]');
      await card.click();
      assert.equal(await card.getAttribute("aria-pressed"),"true");
    }
    await page.click('[data-person-sev=high]');
    assert.equal(await page.locator(".person-issue").count(),0);
    await page.click("[data-person-sev=medium]");
    await capture("people");
    await page.locator(".person-issue").first().click();
    await page.waitForSelector("#right.open");
    await page.keyboard.press("Escape");
    await page.click("[data-tab=routes]");
    await page.waitForSelector("#walkNow");
    await page.click("#walkNow");
    await page.click("[data-t=next]");
    // Steps view by default: where the step came from, the step itself and what runs next
    await page.waitForSelector("#tour .tb-card.now");
    assert.equal(await page.locator("#tour .tb-group").count(),3);
    await page.waitForFunction(()=>document.querySelectorAll("#tour .tb-stage svg path").length>=1);
    assert.equal(await page.locator(".reader-controls select").inputValue(),"2000");
    await page.locator("#tour .tb-card.done").first().click();
    assert.equal(await page.locator(".reader-controls .position").textContent(),"Step 1 of "+(await page.locator("#tour .steps [data-step]").count()));
    await page.click("[data-t=next]");
    await page.setViewportSize({width:390,height:844});
    assert(await page.evaluate(()=>document.querySelector("#tour").scrollWidth<=innerWidth));
    await page.setViewportSize({width:1440,height:900});
    // 3D is one click away and remembered
    await page.click("#tour [data-mode='3d']");
    await page.waitForSelector("#graph canvas:visible");
    assert.equal(await page.locator(".tourTrail button").count(),3);
    await page.click("#tour [data-mode=path]");
    await page.waitForSelector("#tour .tb-card.now");
    await page.click("[data-t=stop]");
    await page.keyboard.press("Escape");
    await page.click("#moreTools");
    await page.click("#toolMenu [data-tool=theme]");
    await page.click("#toolMenu [data-tool=motion]");
    assert.equal(await page.getAttribute("#toolMenu [data-tool=theme]","aria-pressed"),"true");
    await page.keyboard.press("Escape");
    assert(await page.locator("#toolMenu").isHidden());
    await page.keyboard.press("Control+k");
    await page.fill("#palette input","Health");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".work");
    await page.waitForFunction(()=>window.keelAtlas.state.cam.k > .01);
    await page.click("#moreTools");
    await page.click("#toolMenu [data-tool=focus]");
    assert.equal(await page.locator("#tabs").isVisible(), false);
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:390,height:844});
    assert(await page.locator("#tools").isVisible());
    await page.setViewportSize({width:1440,height:900});
    // The UI pass: detail sections, fly along, share links, help, the Map for keyboards, Issues chart, guide
    await page.click('button[data-view="3d"]');
    const ep = await page.evaluate(()=>{const f=new Set((KEEL.findings||[]).flatMap(x=>[x.node,x.cause]));const eps=KEEL.nodes.filter(n=>(n.k||n.kind)==="endpoint");return (eps.find(n=>f.has(n.id))||eps[0]).id});
    await page.evaluate(id=>keel.select(id,{dtab:"issues"}),ep);
    await page.waitForSelector("#right.open [data-sec=risk][open]");
    assert.deepEqual(await page.locator("#right .dtabs button").allInnerTexts().then(t=>t.map(x=>x.split(" ")[0])),["Overview","Load","Tests"]);
    assert(await page.locator("#right .dfoot button").count()>=2);  // the main action stays pinned
    assert((await page.evaluate(()=>keel.link())).includes("#"));
    await page.click("#right [data-act=fly]");
    await page.waitForSelector("#flyBar");
    const flyStep = async()=>page.locator("#flyBar small").innerText();
    const first = await flyStep();
    await page.keyboard.press("ArrowRight");
    assert.notEqual(await flyStep(), first);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#flyBar").count(),0);
    await page.click("#bar .viewSet summary");
    assert(await page.locator("#bar .viewPop").isVisible());
    await page.click("#bar .viewSet summary");
    await page.keyboard.press("Escape");
    await page.locator("body").press("?");
    await page.waitForSelector(".helpDialog[open]");
    await page.keyboard.press("Escape");
    await page.click('button[data-view="map"]');
    await page.waitForFunction(()=>document.querySelectorAll("#atlas-list button").length>0);
    const where = await page.locator("#atlas-list").getAttribute("aria-label");
    await page.waitForFunction(()=>!keelAtlas.state.anim);
    const inside = page.locator("#atlas-list button", {hasText:"go inside"}).first();
    if (await inside.count()) {
      await inside.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(w=>document.querySelector("#atlas-list").getAttribute("aria-label")!==w, where);
    } else {  // deep in the map: Enter on a unit opens its details
      await page.locator("#atlas-list button", {hasText:"Enter for details"}).first().focus();
      await page.keyboard.press("Enter");
      await page.waitForSelector("#right.open");
      await page.keyboard.press("Escape");
    }
    await page.click("[data-tab=issues]");
    const all = await page.locator("#list [data-fid]").count();
    await page.locator(".sevKey [data-sev]:not([disabled])").first().click();
    assert(await page.locator("#list [data-fid]").count()<=all);
    await page.click("[data-igroup=feature]");
    await page.click("[data-igroup=rule]");
    // PR map: recent merges; opened as a file, an unmapped merge shows the command that maps it
    await page.click("[data-tab=impact]");
    await page.waitForSelector(".mergeRow");
    assert.match(await page.locator(".mergeRow").first().innerText(), /#5[\s\S]*feature\/receipts[\s\S]*Show receipt totals/);
    assert.match(await page.locator(".mergeRow").nth(1).locator(".mr-risk").innerText(), /High risk[\s\S]*⛨ 2[\s\S]*⚡ 1[\s\S]*untested 3/);
    await page.locator(".mergeRow").first().click();
    assert.match(await page.locator(".mergeHelp pre").innerText(), /keel merges \. --branch main --last 1/);
    await page.evaluate(()=>keelGuide());
    await page.waitForSelector(".coach");
    await page.locator(".coach .cx").click();
    await page.setViewportSize({width:390,height:844});
    assert(await page.evaluate(()=>{const r=document.querySelector("#tabs").getBoundingClientRect();return r.bottom>=innerHeight-2&&document.documentElement.scrollWidth<=innerWidth}));
    await page.setViewportSize({width:1440,height:900});
    // Exercise the business scenario with synthetic data only.
    await page.evaluate(()=>{
      const api=KEEL.nodes.find(n=>n.kind==="endpoint" && n.file && n.line);
      KEEL.runtime={routes:[{id:api.id,count:100,failed:8,errors:{"503":8},p95:240}],skipped:0};
    });
    await page.click("#business");
    await page.locator(".impactBox input").first().fill("50");
    await page.locator(".impactBox input").last().fill("25");
    assert.match(await page.innerText(".impactBox output"),/100.00/);
    await page.getByText("Open Monitor",{exact:true}).click();
    assert.match(await page.innerText("#list"),/503 × 8/);
    await page.click('[data-monitor="Security"]');
    const location=await page.evaluate(()=>{
      const api=KEEL.nodes.find(n=>n.id===KEEL.runtime.routes[0].id);
      return {artifactLocation:{uri:api.file},region:{startLine:api.line}};
    });
    const report={runs:[{results:[{ruleId:"Example",message:{text:"<em>Example</em>"},locations:[{physicalLocation:location}]}]}]};
    await page.setInputFiles("#reportFile",{name:"test.sarif",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(report))});
    await page.waitForSelector("text=1 linked to source");
    await page.click("#list details summary");
    assert.match(await page.innerText("#list"),/<em>Example<\/em>/);
    await page.click("#list .row");
    await page.waitForSelector('#right [data-sec="code"][open]');
    assert.deepEqual(errors,[]);
    console.log("All views and People checks passed");
  } finally { await browser.close(); }
})();
