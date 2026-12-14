// Run against the generated two-repository sample in docs/architecture-intelligence.md.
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
    assert.equal(await page.locator(".archModes button").count(),3);
    assert.equal(await page.locator(".topoDiagram").evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length),3);
    await page.getByText("View all relationships",{exact:true}).click();
    assert.equal(await page.locator(".relBoard path").count(),3);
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
    for(const width of [1024,390]){
      await page.setViewportSize({width,height:800});
      assert(await page.locator(".topology").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert(await page.locator(".topology>header").evaluate(el=>[...el.children].every(c=>c.getBoundingClientRect().right<=innerWidth+1)),"header fits at "+width);
    }
    assert.deepEqual(errors,[]);
    console.log("Architecture checks passed");
  }finally{await browser.close()}
})();
