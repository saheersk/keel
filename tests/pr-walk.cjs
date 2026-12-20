// Keel Skyline's PR side panel: step through a pull request one commit at a time.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const {pathToFileURL} = require("node:url");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined,args:["--enable-unsafe-swiftshader"]});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve(process.argv[2], "index.html")).href + "?view=city");
    const city = page.locator("#city");
    await city.locator(".city-loading").waitFor({state:"detached"});

    // A comparison opens in PR impact with the commits listed beside the city.
    assert.equal(await city.locator("[data-mode=changes]").getAttribute("aria-pressed"), "true");
    const panel = city.locator(".city-pr");
    await panel.waitFor();
    assert.equal(await panel.locator("h2").innerText(), "Commits in this PR");
    assert.match(await panel.locator(".city-pr-nav span").innerText(), /All changes/);
    const steps = panel.locator("ol > li > button");
    assert.equal(await steps.count(), 2);  // All changes, then the one commit

    // Picking a commit lights only its towers and lists them; Next and Previous step through.
    await panel.locator(".city-pr-nav button[aria-label=Next]").click();
    assert.match(await panel.locator(".city-pr-nav span").innerText(), /1 of 1/);
    assert.match(await steps.nth(1).getAttribute("aria-current"), /true/);
    assert.match(await city.locator(".city-guide").innerText(), /^Commit 1 of 1 · \d+ towers? changed/);
    // With the panel open, the hint line sits at the top of the panel instead of floating under the city.
    assert.match(await panel.locator(".city-pr-status").innerText(), /^Commit 1 of 1 · \d+ towers? changed/);
    assert(await city.locator(".city-guide").isHidden());
    // District labels never overlap each other or the panel.
    const boxes = await city.locator(".city-labels button:not([hidden])").evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON()));
    const side = await panel.boundingBox();
    for (const [i, a] of boxes.entries()) {
      assert(a.right <= side.x + 1, "label under the panel");
      for (const b of boxes.slice(i + 1)) assert(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, "labels overlap");
    }
    const towers = panel.locator(".city-pr-towers button");
    assert(await towers.count() >= 1);

    // A tower opens its panel; closing it comes back to the same commit.
    await towers.first().click();
    await city.locator(".city-drawer h2").waitFor();
    assert(await panel.isHidden());
    await city.locator("[data-back]").click();
    await panel.waitFor();
    assert.match(await panel.locator(".city-pr-nav span").innerText(), /1 of 1/);

    // All changes goes back to the whole pull request; other modes hide the panel.
    await panel.locator(".city-pr-nav button[aria-label=Previous]").click();
    assert.match(await panel.locator(".city-pr-nav span").innerText(), /All changes/);
    await city.locator("[data-mode=districts]").click();
    assert(await panel.isHidden());
    // On a phone the key must leave the skyline clear until requested.
    await page.setViewportSize({width:390,height:844});
    await city.locator("[data-mode=changes]").click();
    const expand=city.locator("[data-sheet]");
    const initial=(await panel.boundingBox()).height;
    await expand.click();
    assert((await panel.boundingBox()).height>initial);
    await expand.click();
    await panel.locator(".pr-compare summary").click();
    assert(await panel.locator(".pr-compare table").isVisible());
    await panel.locator(".pr-compare summary").click();
    const key=city.locator(".city-key");
    await key.locator("summary").waitFor();
    assert(await key.locator("ul").isHidden());
    await key.locator("summary").click();
    assert(await key.locator("ul").isVisible());
    await page.setViewportSize({width:1366,height:800});
    await key.locator("summary").waitFor({state:"hidden"});
    assert(await key.locator("ul").isVisible());
    await city.locator(".city-tools").click();
    await city.locator("[data-present]").click();
    assert(await panel.isHidden());
    await page.keyboard.press("Escape");
    assert(await panel.isVisible());
    await city.locator(".city-tools").click();
    const saved=page.waitForEvent("download");
    await city.locator("[data-snapshot]").click();
    const image=await saved;
    assert.equal(image.suggestedFilename(),"keel-changes.png");
    assert.equal(await image.failure(),null);
    assert.deepEqual(errors, []);
    console.log("PR walk checks passed");
  } finally { await browser.close(); }
})();
