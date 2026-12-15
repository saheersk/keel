// Exercise the actual paint loop without enforcing a hardware-specific FPS in CI.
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
    const url = pathToFileURL(path.resolve(process.argv[2], "index.html")).href;
    await page.goto(url + "?view=map");
    await page.waitForFunction(() => window.keelAtlas?.state?.L);
    await page.evaluate(() => keelChange.open());
    await page.locator("#changeHome [data-mode='3d']").waitFor();
    for(const width of [390,1280,1440]){
      await page.setViewportSize({width,height:850});
      assert(await page.locator("#changeHome").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await page.locator("#views [data-view=map]").click();
    await page.locator("#changeHome").waitFor({state:"hidden"});
    await page.waitForTimeout(500);
    await page.evaluate(()=>{
      const pen=document.querySelector("#atlas-cv").getContext("2d");
      const clear=pen.clearRect.bind(pen);
      window.paints=0;
      pen.clearRect=(...args)=>{paints++;clear(...args)};
      for(let i=0;i<20;i++)keelAtlas.draw();
    });
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(()=>paints),1);
    await page.goto(url+"?view=system");
    await page.locator("#syspk").waitFor();
    const hasTraffic=()=>{
      const cv=document.querySelector("#syspk");
      return new Uint32Array(cv.getContext("2d").getImageData(0,0,cv.width,cv.height).data.buffer).some(Boolean);
    };
    await page.waitForFunction(hasTraffic,null,{polling:200});
    await page.evaluate(()=>document.body.classList.add("motion"));
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(hasTraffic),false);
    await page.evaluate(()=>document.body.classList.remove("motion"));
    await page.waitForFunction(hasTraffic,null,{polling:200});
    await page.evaluate(()=>keelChange.open());
    await page.locator("#changeHome [data-mode=issues]").click();
    assert.deepEqual(await page.evaluate(()=>[keel.state.view,keel.state.tab]),["map","issues"]);
    await page.goto(url+"?lab");
    await page.waitForFunction(()=>window.keel?.state.view==="3d");
    assert.equal(new URL(page.url()).search,"?view=3d");
    await page.evaluate(()=>keel.applyView("system"));
    for(const width of [1440,1352,1280,1111,1024,901,850,720,490,390,360,320]){
      await page.setViewportSize({width,height:850});
      const fits=await page.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect();
        const views=rect("#views"), tools=rect("#tools"), button=rect("#business");
        const bar=document.querySelector("#tools");
        const spaces=rect(".spaces");
        if(spaces.right>views.left)return "workspaces overlap the views by "+Math.ceil(spaces.right-views.left)+"px";
        if(views.right>innerWidth)return "views overflow the window";
        if(!(views.right<=button.left || tools.bottom<=views.top))return "views overlap the Business button";
        if(bar.scrollWidth>bar.clientWidth+1)return "tools overflow by "+(bar.scrollWidth-bar.clientWidth)+"px";
        return "";
      });
      assert.equal(fits,"","Toolbar at "+width+"px");
    }
    await page.setViewportSize({width:1352,height:900});
    await page.keyboard.press("4");
    const city=page.locator("#city");
    await city.locator("canvas").waitFor();
    await city.locator(".city-loading").waitFor({state:"detached"});
    if(await city.locator("input").inputValue())throw new Error("the 4 key that opened Skyline was typed into its search box");
    if(await page.evaluate(()=>innerWidth<=520)&&await city.locator("input").getAttribute("placeholder")!=="Search")throw new Error("Skyline search placeholder is too long for a phone");
    // Hovering a tower names it; find one by sweeping the middle of the city.
    let named=false;
    for(let x=520;x<=840&&!named;x+=16)for(let y=330;y<=560&&!named;y+=16){
      await page.mouse.move(x,y);await page.waitForTimeout(20);
      named=await city.locator(".city-tip").isVisible();
    }
    assert(named,"Hovering a tower shows its name");
    assert.equal(await city.locator("canvas").evaluate(c=>c.style.cursor),"pointer");
    await city.locator("[data-flight]").click();
    await city.locator("[data-mode=issues]").click();
    await city.locator("input").fill("checkout");
    await city.locator("input").press("Enter");
    await city.locator(".city-drawer").waitFor();
    const network=[];
    page.on("request",r=>network.push(r.url()));
    await city.locator("[data-trace]").click();
    const steps=city.locator(".city-steps button");
    assert(await steps.count()>1);
    await steps.last().click();
    assert.equal(await steps.last().getAttribute("aria-pressed"),"true");
    await city.locator("[data-return]").click();
    await city.locator(".city-unit button").nth(1).click();
    await city.locator(".city-step-detail h2").waitFor();
    assert.deepEqual(network,[]);
    await city.locator("[data-back]").click();
    await city.locator("[data-exit]").click();
    await city.waitFor({state:"detached"});
    await page.goto(url+"?view=city");
    await city.locator("[data-pause]").click();
    assert.equal(await city.locator("[data-pause]").innerText(),"Play");
    await page.keyboard.press("Escape");
    await city.waitFor({state:"detached"});
    assert.deepEqual(errors,[]);
    console.log("Navigation, mobile overview, frame coalescing and traffic checks passed");
  }finally{await browser.close()}
})();
