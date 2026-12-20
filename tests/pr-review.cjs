// Run against the generated shop. Serve the same viewer at a root and two comparison URLs in memory.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

(async () => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || undefined,args:["--enable-unsafe-swiftshader"]});
  try {
    const dir = path.resolve(process.argv[2]), base = "https://keel.test/";
    const shop = JSON.parse(fs.readFileSync(path.join(dir,"graph.json")));
    const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:"reduce"});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e=>errors.push(e.message));
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text}}});
    });
    const merge = {sha:"a".repeat(40),key:"0123456789abcdef",pr:42,into:"main",title:"Cart totals",author:"Shop",files:1,added:2,removed:1};
    const live = {...merge,sha:"b".repeat(40),key:"fedcba9876543210",into:"dev",pr:43};
    const pair = {key:merge.key,merge,base:"before",head:"after"};
    const unit = shop.nodes.find(n=>n.name==="get_cart");
    const endpoint = shop.nodes.find(n=>n.name==="GET /api/cart");
    const other = shop.nodes.find(n=>n.name==="add_item");
    const finding = (id,category,node=unit)=>({id,title:id,category,severity:"high",node:node.id,file:node.file,line:node.line,fix:"Fix "+id,tech:"Evidence "+id});
    const findings = [finding("Batch requests","performance"),finding("Verify access","security",endpoint),
      {...finding("Handle errors","reliability",other),cause:unit.id},finding("Unrelated","security",other)];
    const comparison = {...shop,findings,diff:{...pair,changed:[unit.id],impacted:[endpoint.id],newFindings:["Batch requests"]},
      nodes:shop.nodes.map(n=>n===unit?{...n,change:"modified"}:n===endpoint?{...n,impacted:true}:n)};
    let request, build = "one", moved = 0, mergeList = [live];
    await page.route(base+"**",route=>{
      const {pathname} = new URL(route.request().url());
      if(pathname==="/__keel/refs")return route.fulfill({json:{current:"main",branches:["main","dev"],tags:[]}});
      if(pathname==="/__keel/merges")return route.fulfill({json:new URL(route.request().url()).searchParams.get("ref")==="dev"?mergeList:[merge]});
      if(pathname==="/__keel/live")return route.fulfill({json:{build,refs:moved,building:false,error:""}});
      if(pathname==="/__keel/compare"){request=route.request().postDataJSON();return route.fulfill({json:{key:live.key}})}
      if(pathname==="/reviews.json")return route.fulfill({json:[pair]});
      if(pathname.endsWith("graph.js")){
        const data = pathname.includes(merge.key)?comparison:pathname.includes(live.key)?
          {...comparison,findings:[],diff:{...comparison.diff,key:live.key,merge:live,newFindings:[]}}:
          {...shop,meta:{...shop.meta,branch:"HEAD",build},merges:[merge],reviews:[pair]};
        return route.fulfill({contentType:"application/javascript",body:"window.KEEL="+JSON.stringify(data)});
      }
      const file = path.join(dir,path.basename(pathname));
      return fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404});
    });

    const review = page.locator("#list keel-pr-issues"), city = page.locator("#city");
    const copy = async (root,selector="[data-copy-group]")=>{
      await root.locator(selector).first().click();
      return page.evaluate(()=>window.copied);
    };
    await page.goto(base+"index.html?view=3d&tab=impact");
    await page.click("#list .mergeRow");
    await review.waitFor();
    assert.equal(await page.evaluate(()=>keel.state.view),"3d");
    assert(await page.locator("#changeHome").isHidden());
    const all = await copy(review);
    assert.match(all,/3 issues.*PR #42/);
    for(const item of findings.slice(0,3))assert(all.includes(item.fix));
    assert(!all.includes("Unrelated"));
    await review.locator("[data-category=security]").click();
    assert.equal(await review.locator(".pr-row").count(),1);
    await review.locator("[data-category=performance]").click();
    const both = await copy(review);
    assert.match(both,/2 issues/);
    assert(!both.includes("Handle errors"));
    await review.locator("[data-new]").click();
    assert.match(await copy(review),/1 issue .*PR #42/);
    await review.locator("[data-all]").click();
    assert.match(await copy(review,"[data-copy-one]"),/1 issue .*PR #42/);
    await review.locator("[data-copy-one]").first().filter({hasText:"Copied ✓"}).waitFor();
    await page.click("#list [data-pronly]");
    assert.equal(await page.evaluate(()=>keel.state.view),"3d");
    await page.click("#views [data-view=map]");
    assert(await page.evaluate(()=>keelAtlas.state.prOnly && keelAtlas.state.L.items.every(i=>i.g?.changed || i.g?.impacted)));
    await page.click("#list [data-pronly]");
    assert.equal(await page.evaluate(()=>keel.state.view),"map");
    await page.click("#list [data-review-back]");
    await page.click("#list .mergeRow");
    await review.waitFor();
    assert.equal(await page.evaluate(()=>keel.state.view),"map");

    await page.click("#views [data-view='3d']");
    await page.click("#views [data-view=city]");
    await city.locator(".reviewBack").click();
    await city.locator(".mergeRow").click();
    const panel = city.locator("keel-pr-issues");
    assert.equal(await copy(panel),all);
    await panel.locator("[data-category=performance]").click();
    assert.equal(await city.locator(".city-labels [data-issues]").getAttribute("data-issues"),"1");
    await panel.locator(".pr-row summary").click();
    await panel.locator("[data-locate-issue]").click();
    assert.equal(await city.locator(".city-unit .city-issue").count(),1);
    await city.locator("[data-trace]").click();
    assert.equal(await city.locator('.city-steps .has-issue[aria-pressed=true]').count(),1);
    assert.equal(await city.locator(".city-steps .has-issue").count(),1);
    await city.locator("[data-back]").click();
    await city.locator("[data-exit]").click();
    await city.waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>keel.state.view),"3d");
    assert.equal(await review.locator("[data-category=performance]").getAttribute("aria-pressed"),"true");

    await page.goto(base+"index.html?view=city");
    await city.locator("[data-mode=changes]").click();
    await city.locator("[data-merge-ref]").selectOption("dev");
    await city.locator(".mergeRow",{hasText:"#43"}).click();
    await panel.waitFor();
    assert.deepEqual(request,{merge:live.sha,into:"dev"});
    assert.match(await panel.innerText(),/0 PR issues/);
    assert.equal(await panel.locator("[data-copy-group]").count(),0);
    await city.locator(".reviewBack").click();
    await city.locator(".mergeRow",{hasText:"#43"}).waitFor();
    assert.equal(await city.locator("[data-merge-ref]").inputValue(),"dev");

    // The server follows git. Another branch moving refreshes the list in place; the mapped branch moving
    // rebuilds the map, and the page reloads itself back into Skyline on the same mode.
    await page.goto(base+"index.html?view=3d&tab=impact&into=dev");
    await page.click("#views [data-view=city]");
    await city.locator(".mergeRow",{hasText:"#43"}).waitFor();
    await page.evaluate(()=>{window.stayed=true});
    mergeList = [{...live,sha:"c".repeat(40),key:"aaaaaaaaaaaaaaaa",pr:44,title:"Faster search"},live];
    moved = 1;
    await city.locator(".mergeRow",{hasText:"#44"}).waitFor();
    assert(await page.evaluate(()=>window.stayed));
    assert.equal(await page.locator("#followBadge").textContent(),"● live");
    const reloaded = page.waitForEvent("load",{timeout:10000});
    build = "two";
    await reloaded;
    await city.waitFor();
    assert.equal(await page.evaluate(()=>[window.stayed,KEEL.meta.build,document.querySelector("#city").dataset.mode,keel.state.tab].join()),",two,changes,impact");
    assert.deepEqual(errors,[]);
    console.log("PR prompts, view continuity, live navigation, following git and Skyline issue markers passed");
  } finally { await browser.close(); }
})();
