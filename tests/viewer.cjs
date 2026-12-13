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
      const input = page.locator(".work input").first();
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
    assert.deepEqual(errors,[]);
    console.log("All views and People checks passed");
  } finally { await browser.close(); }
})();
