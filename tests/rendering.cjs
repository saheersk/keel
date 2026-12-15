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
    assert.deepEqual(errors,[]);
    console.log("Navigation, mobile overview, frame coalescing and traffic checks passed");
  }finally{await browser.close()}
})();
