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
    await page.click('[data-tool=focus]');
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
    if (await page.locator('[data-tab=evidence]').count()) {
      await page.click('[data-tab=evidence]');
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
    await page.click("[data-tool=theme]");
    await page.click("[data-tool=motion]");
    await page.keyboard.press("Control+k");
    await page.fill("#palette input","Health");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".work");
    await page.waitForFunction(()=>window.keelAtlas.state.cam.k > .01);
    await page.click("[data-tool=focus]");
    assert.equal(await page.locator("#tabs").isVisible(), false);
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:390,height:844});
    assert(await page.locator("#tools").isVisible());
    await page.setViewportSize({width:1440,height:900});
    assert.deepEqual(errors,[]);
    console.log("All views and People checks passed");
  } finally { await browser.close(); }
})();
