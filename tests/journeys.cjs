// Keel Skyline's Journeys: what customers do, the towers they pass through and where they get stuck.
// argv[2]: the shop mapped with its watch list and a traffic sample. argv[3]: a map with screens and no watch list.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const {pathToFileURL} = require("node:url");
const path = require("node:path");

async function openCity(page, dir){
  await page.goto(pathToFileURL(path.resolve(dir, "index.html")).href + "?view=city");
  const city = page.locator("#city");
  await city.locator(".city-loading").waitFor({state:"detached"});
  await city.locator("[data-mode=journeys]").click();
  return city;
}

(async () => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined,args:["--enable-unsafe-swiftshader"]});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));

    // Named journeys from keel.json, with real failures and slow steps from traffic.
    let city = await openCity(page, process.argv[2]);
    const panel = city.locator(".city-pr");
    await panel.waitFor();
    assert.equal(await panel.locator("h2").innerText(), "Customer journeys");
    assert.match(await panel.innerText(), /From the watch list in keel\.json/);
    assert.match(await city.locator(".city-key").innerText(), /People get stuck here/);
    const names = await panel.locator("ol > li > button b").allInnerTexts();
    assert.deepEqual(names.slice(1).sort(), ["Add to cart", "Complete checkout", "Create an account", "Refund a payment"]);
    assert.match(await city.locator(".city-guide").innerText(), /^4 journeys · \d+ places? people get stuck/);

    // Checkout: starts at its screen, fails for 1 in 4 people at the server.
    await panel.locator("ol > li > button", {hasText:"Complete checkout"}).click();
    const stops = panel.locator(".city-pr-towers button");
    assert.match(await stops.first().innerText(), /SCREEN\s+CheckoutPage/i);
    const failing = stops.filter({hasText:"POST /api/orders/checkout"});
    assert.match(await failing.innerText(), /25 in 100 requests fail here/);
    assert.equal(await failing.getAttribute("class"), "stuck");
    assert.match(await city.locator(".city-guide").innerText(), /^Complete checkout · \d+ stops · \d+ places? people get stuck/);

    // Add to cart is slow; a stop opens its tower, and closing it returns to the journey.
    await panel.locator(".city-pr-nav button[aria-label=Previous]").click();
    await panel.locator("ol > li > button", {hasText:"Add to cart"}).click();
    assert.match(await panel.locator(".city-pr-towers").innerText(), /Slow: some requests take 2\.4 seconds/);
    await panel.locator(".city-pr-towers button").first().click();
    await city.locator(".city-drawer h2").waitFor();
    assert(await panel.isHidden());
    await city.locator("[data-back]").click();
    await panel.waitFor();
    assert.match(await panel.locator("[aria-current=true]").innerText(), /Add to cart/);

    // The tour stops where people get stuck.
    await city.locator("[data-flight]").click();
    const bot = city.locator(".city-bot");
    const seen = [], started = Date.now();
    while(await bot.isVisible() && Date.now() - started < 40000){
      const t = await bot.locator("strong").innerText().catch(() => "");
      if(seen.at(-1) !== t) seen.push(t);
      if(t === "Where people get stuck"){
        assert.match(await bot.innerText(), /People on "Complete checkout" get stuck at POST \/api\/orders\/checkout\. 25 in 100 requests fail here/);
        assert.match(await bot.getAttribute("class"), /mood-worried/);
        break;
      }
      await page.waitForTimeout(150);
    }
    assert(seen.includes("Where people get stuck"), seen.join(", "));
    await city.locator("[data-flight]").click();

    // A link can open Skyline straight on Journeys.
    await page.goto(pathToFileURL(path.resolve(process.argv[2], "index.html")).href + "?view=city&mode=journeys");
    await page.locator("#city .city-pr h2", {hasText:"Customer journeys"}).waitFor();

    // Without a watch list, each screen is a journey; without traffic, stuck points are only likely.
    city = await openCity(page, process.argv[3]);
    await city.locator(".city-pr").waitFor();
    assert.match(await city.locator(".city-pr").innerText(), /Each screen, followed to the server/);
    assert.equal(await city.locator(".city-pr pre").textContent(), "keel analyze . --telemetry traffic.jsonl");
    assert(await city.locator(".city-pr ol > li > button b", {hasText:/^Opens /}).count() >= 1);
    assert.deepEqual(errors, []);
    console.log("Journey checks passed");
  } finally { await browser.close(); }
})();
