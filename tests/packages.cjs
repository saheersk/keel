// Keel Skyline's Packages mode and tour on a small monorepo with one vulnerable library.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const {pathToFileURL} = require("node:url");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined,args:["--enable-unsafe-swiftshader"]});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(10000);
    const errors = [], network = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(pathToFileURL(path.resolve(process.argv[2], "index.html")).href + "?view=city");
    const city = page.locator("#city");
    await city.locator(".city-loading").waitFor({state:"detached"});
    page.on("request", r => network.push(r.url()));

    // A vulnerable library puts a dot on the Packages button and a warning in plain words.
    const packagesBtn = city.locator("[data-mode=packages]");
    assert(await packagesBtn.evaluate(b => b.classList.contains("city-alert")));
    await packagesBtn.click();
    assert.match(await city.locator(".city-guide").innerText(), /1 library has a known security problem/);
    assert.match(await city.locator("footer strong").innerText(), /4 packages · 5 outside libraries/);

    // The yard lists the problem; the library panel says what it affects and how to fix it.
    await city.locator(".city-labels button", {hasText:"Outside libraries"}).click();
    await city.locator(".city-drawer h2", {hasText:"Libraries your code uses"}).waitFor();
    await city.locator(".city-list button", {hasText:"lodash"}).first().click();
    const leak = city.locator(".city-leak");
    await leak.waitFor();
    const text = await leak.innerText();
    assert.match(text, /High security problem/);
    assert.match(text, /What it affects/);
    assert.match(text, /Upgrade lodash to 4\.17\.21 or later/);
    assert.equal(await leak.locator("code").innerText(), "npm install lodash@4.17.21");
    assert.match(await city.locator(".city-drawer").innerText(), /2 versions asked for/);

    // A district panel shows which packages it uses.
    await city.locator(".city-list button", {hasText:"@shop/web"}).click();
    assert.match(await city.locator(".city-drawer").innerText(), /Uses 1 library with a known security problem/);

    // A plain color key for each mode.
    const key = city.locator(".city-key");
    assert.match(await key.innerText(), /Pipe: one part uses another's code/);
    assert.match(await key.innerText(), /Known security problem \(leaking\)/);
    await city.locator("[data-mode=issues]").click();
    assert.match(await key.innerText(), /Has a problem to fix/);
    await city.locator("[data-mode=packages]").click();

    // The tour drives itself, two seconds a stop, and looks worried at the leak. Pause holds it.
    await city.locator("[data-flight]").click();
    const bot = city.locator(".city-bot");
    await bot.waitFor();
    assert.equal(await bot.locator("strong").innerText(), "Hi, I'm Keel");
    assert.equal(await bot.locator("[data-tour-next], [data-tour-back]").count(), 0);
    await city.locator("[data-pause]").click();
    const held = await bot.locator("strong").innerText();
    await page.waitForTimeout(2600);
    assert.equal(await bot.locator("strong").innerText(), held, "Pause holds the tour");
    await city.locator("[data-pause]").click();
    const moods = [], started = Date.now();
    while(await bot.isVisible() && Date.now() - started < 40000){
      const mood = (await bot.getAttribute("class")).replace(/city-bot mood-(\w+).*/, "$1") + ":" + await bot.locator("strong").innerText().catch(() => "");
      if(moods.at(-1) !== mood) moods.push(mood);
      await page.waitForTimeout(200);
    }
    assert(moods.includes("worried:A leaking pipe"), moods.join(", "));
    assert.equal(moods.at(-1), "proud:That's the tour");
    const seconds = (Date.now() - started) / 1000;
    assert(seconds < moods.length * 2.6 + 3, "about two seconds a stop, took " + seconds + "s for " + moods.length);
    assert.deepEqual(network, []);
    assert.deepEqual(errors, []);
    console.log("Packages, leak and tour checks passed");
  } finally { await browser.close() }
})().catch(e => { console.error(e); process.exit(1) });
