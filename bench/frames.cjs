// Run with Playwright and a generated map. Exercise real drawing while the camera moves.
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',args:['--enable-unsafe-swiftshader']});
  try {
    for(const dir of process.argv.slice(2)){
      const p=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:2});
      const errors=[];
      p.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,140))});
      await p.addInitScript(()=>{localStorage.setItem('keel.introSeen','1');localStorage.setItem('keel.view','map')});
      await p.goto(pathToFileURL(path.resolve(dir,'index.html')).href);
      await p.waitForFunction(()=>window.keel?.graph&&window.keelAtlas?.state?.L,null,{timeout:10000});
      console.log(dir,await p.evaluate(()=>{
        const gl=keel.graph.renderer().getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info');
        return {nodes:KEEL.nodes.length,links:KEEL.edges.length,renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unknown'};
      }));
      for(const view of ['map','system','3d']){
        await p.evaluate(v=>{keelChange.close();if(keel.state.view!==v)keel.applyView(v)},view);
        await p.waitForTimeout(view==='3d'?3000:750);
        console.log(view,await p.evaluate(async v=>{
          const {graph}=keel,atlas=keelAtlas.state,x=atlas.cam.x;
          const frames=[],ctrl=graph.controls(),initial=ctrl.autoRotate;
          if(v==='3d')ctrl.autoRotate=true;
          const start=performance.now();
          await new Promise(done=>requestAnimationFrame(function frame(t){
            if(v==='map'){atlas.cam.x=x+100*Math.sin((t-start)*.003);keelAtlas.draw()}
            frames.push(t);
            if(t-start>=3000)done();else requestAnimationFrame(frame);
          }));
          ctrl.autoRotate=initial;
          const ms=frames.slice(1).map((t,i)=>t-frames[i]).sort((a,b)=>a-b);
          return {fps:+(1000*ms.length/(frames.at(-1)-frames[0])).toFixed(1),p95:+ms[Math.floor(ms.length*.95)].toFixed(1),over33:ms.filter(t=>t>33.4).length};
        },view));
      }
      if(errors.length)process.exitCode=1;
      await p.close();
    }
  }finally{await browser.close()}
})();
