// The city uses the offline map only. Roads show inferred connections, not telemetry.
(() => {
  const T = window.HV.THREE, K = window.keel, G = window.KEEL;
  const palette = [0x60e8ce,0x76baff,0xb399ff,0x54d8f5,0xffc687,0x83b5ff,0x69dac9,0xaeabff,0x8ec3e7];
  const slots = [[0,0],[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]];
  const number = n => n.toLocaleString();
  const vec = (x=0,y=0,z=0) => new T.Vector3(x,y,z);
  const esc = s => String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  const hex = col => "#"+col.toString(16).padStart(6,"0");
  const clamp = (x,min,max)=>Math.max(min,Math.min(x,max));
  // Walk real directed edges, even when several units share a building.
  // Keep one simple path. A missing link ends the walk rather than inventing a hop.
  function pathIndex() {
    const incoming=new Map(), outgoing=new Map();
    function add(index,key,edge) {
      if(!index.has(key))index.set(key,[]);
      index.get(key).push(edge);
    }
    for(const e of G.edges){
      if(e.change==="removed"||e.source===e.target || !K.byId.has(e.source) || !K.byId.has(e.target))continue;
      add(incoming,e.target,e);add(outgoing,e.source,e);
    }
    const rank=["http","handles","writes","reads","external","enqueues","runs","calls","renders","depends","tests"];
    const priority=e=>rank.includes(e.kind)?rank.indexOf(e.kind):rank.length;
    for(const map of [incoming,outgoing])for(const edges of map.values())edges.sort((a,b)=>priority(a)-priority(b));
    function options(ids,i,back) {
      if((back?ids.length-i:i+1)>=32)return [];
      const blocked=new Set(back?ids.slice(i):ids.slice(0,i+1));
      const choices=(back?incoming:outgoing).get(ids[i])||[];
      return choices.filter(e=>!blocked.has(back?e.source:e.target));
    }
    function complete(ids,edges,back){
      const start=back?ids[0]:ids.at(-1);
      const terminal=n=>back ? n.kind==="page" : ["table","external","missing_endpoint"].includes(n.kind);
      if(terminal(K.byId.get(start)))return;
      const seen=new Set(ids),queue=[{id:start}],index=back?incoming:outgoing;
      let best,score=-1;
      for(let i=0;i<queue.length;i++){
        const item=queue[i],n=K.byId.get(item.id);
        if(item.parent){
          if(terminal(n)){best=item;break}
          const value=back&&n.kind==="endpoint"?3:n.kind==="handler"?2:!index.has(item.id)?1:0;
          if(value>score){best=item;score=value}
        }
        if(item.depth>=12)continue;
        for(const e of index.get(item.id)||[]){
          const id=back?e.source:e.target;
          if(seen.has(id)||e.kind==="tests")continue;
          seen.add(id);
          queue.push({id,parent:item,edge:e,depth:(item.depth||0)+1});
        }
      }
      const steps=[];
      for(let it=best;it?.parent;it=it.parent)steps.push(it);
      for(const step of steps.reverse()){
        if(ids.length>=32)break;
        if(back){ids.unshift(step.id);edges.unshift(step.edge)}
        else{ids.push(step.id);edges.push(step.edge)}
      }
    }
    function route(seed,via){
      const ids=via?[via.source,via.target]:[seed.id],edges=via?[via]:[];
      complete(ids,edges,true);complete(ids,edges,false);
      return {ids,edges};
    }
    function branch(path,i,back,edge){
      const ids=back?[edge.source,...path.ids.slice(i)]:[...path.ids.slice(0,i+1),edge.target];
      const edges=back?[edge,...path.edges.slice(i)]:[...path.edges.slice(0,i),edge];
      complete(ids,edges,back);
      return {ids,edges};
    }
    return {route,options,branch,degree:n=>(incoming.get(n.id)?.length||0)+(outgoing.get(n.id)?.length||0)};
  }

  function model() {
    const folders=new Map(), owner=new Map(), blocks=[], districts=[];
    for(const n of G.nodes) {
      const file=n.file || "("+n.kind+")";
      const parts=file.split("/"); parts.pop();
      let folder=parts.slice(0,2).join("/") || "Root";
      if(["src","app"].includes(parts[1]) && parts[2])folder+="/"+parts[2];
      if(!folders.has(folder))folders.set(folder,new Map());
      const files=folders.get(folder);
      if(!files.has(file))files.set(file,[]);
      files.get(file).push(n);
    }
    const weight=files=>[...files.values()].reduce((s,a)=>s+a.length,0);
    const ranked=[...folders].sort((a,b)=>weight(b[1])-weight(a[1]));
    if(ranked.length>9)ranked.push(["Other modules",new Map(ranked.splice(8).flatMap(([,f])=>[...f]))]);
    for(const [i,[label,files]] of ranked.entries()){
      const [dx,dz]=slots[i], x=dx*12,z=dz*12;
      const district={x,z,label,color:palette[i],blocks:[],size:weight(files)};
      districts.push(district);
      // Bound draw and pick costs. Keep contiguous paths together in large folders.
      const sorted=[...files].sort(([a],[b])=>a.localeCompare(b));
      const count=Math.min(49,sorted.length),side=Math.ceil(Math.sqrt(count));
      const cell=10/Math.max(3,side);
      const dense=G.nodes.length>2500;
      for(let j=0;j<count;j++){
        const group=sorted.slice(Math.floor(j*sorted.length/count),Math.floor((j+1)*sorted.length/count));
        const nodes=group.flatMap(([,ns])=>ns);
        const row=Math.floor(j/side),cols=Math.min(side,count-row*side);
        const b={district,files:group,nodes,index:blocks.length,issues:[],links:new Map(),
          x:x+cell*(j%side-(cols-1)/2),z:z+cell*(row-(Math.ceil(count/side)-1)/2),
          w:cell*((dense?.47:.55)+.22*((j*7+i*3)%11)/10),
          h:dense ? .5+Math.min(10,.56*Math.sqrt(nodes.length)) : .6+Math.log2(nodes.length+1)*1.09,
          changed:nodes.some(n=>n.change),impact:nodes.some(n=>n.impacted)};
        blocks.push(b);district.blocks.push(b);
        for(const n of nodes)owner.set(n.id,b);
      }
    }
    for(const f of G.findings||[])owner.get(f.node)?.issues.push(f);
    const priority={high:3,medium:2,low:1};
    for(const block of blocks)block.issues.sort((a,b)=>priority[b.severity]-priority[a.severity]);
    const roads=[];
    for(const e of G.edges){
      if(e.kind==="tests"||e.change==="removed")continue;
      const a=owner.get(e.source),b=owner.get(e.target);
      if(!a||!b||a===b)continue;
      if(!a.links.has(b)){
        const road={a,b,count:0,http:0,edge:e};
        a.links.set(b,road);roads.push(road);
      }
      const r=a.links.get(b);r.count++;if(e.kind==="http"){r.http++;r.edge=e}
    }
    roads.sort((a,b)=>b.http-a.http || b.count-a.count);
    return {blocks,districts,roads,owner};
  }

  // The facade pattern is evaluated in the material. Every building shares one draw call.
  function towers(blocks){
    const material=new T.ShaderMaterial({
      vertexShader:`
        varying vec3 side, tint;
        varying vec2 pane;
        void main(){
          side=normal;
          tint=instanceColor;
          pane=uv*vec2(max(3.,floor(instanceMatrix[0].x*4.)),max(3.,floor(instanceMatrix[1].y*3.)));
          gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
        }`,
      fragmentShader:`
        varying vec3 side, tint;
        varying vec2 pane;
        void main(){
          vec2 p=fract(pane);
          float seed=fract(sin(dot(floor(pane),vec2(47.7,81.3)))*4358.);
          float light=step(.2,p.x)*step(p.x,.82)*step(.27,p.y)*step(p.y,.75);
          float face=abs(side.x)>.1?.68:1.;
          vec3 base=vec3(.012,.023,.051)+tint*.063;
          vec3 col=(base+tint*light*(.055+step(.55,seed)*.72))*face;
          if(side.y>.5)col=base+tint*.22;
          gl_FragColor=vec4(col,1.);
          #include <colorspace_fragment>
        }`
    });
    const mesh=new T.InstancedMesh(new T.BoxGeometry(),material,Math.max(32,blocks.length));

    return mesh;
  }

  function sceneFor(canvas,data){
    const {blocks,districts,roads}=data;
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,230);
    const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
    const geometry=new T.BoxGeometry(), basic=new T.MeshBasicMaterial();
    const buildings=towers(blocks);
    scene.add(buildings);
    const parts=[];
    function tile(x,y,z,w,h,d,color){
      parts.push([new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z),new T.Color(color)]);
    }
    const grid=new T.GridHelper(160,160,0x233850,0x152a43);
    grid.position.y=-1.1;scene.add(grid);
    for(const d of districts){
      tile(d.x,-.59,d.z,11.95,.56,11.95,0x101c2d);
      tile(d.x,-.16,d.z,10.8,.29,10.8,0x21354c);
      for(const sign of [-1,1]){
        tile(d.x+sign*5.42,-.06,d.z,.04,.055,10.86,d.color);
        tile(d.x,-.06,d.z+sign*5.42,10.86,.055,.04,d.color);
        for(let j=-5;j<=5;j++){
          tile(d.x+sign*5.82,-.28,d.z+j,.04,.04,.48,0x697c90);
          tile(d.x+j,-.28,d.z+sign*5.82,.48,.04,.04,0x697c90);
        }
      }
    }
    for(const b of blocks){
      tile(b.x,.035,b.z,b.w+.22,.09,b.w+.22,0x102033);
      tile(b.x,b.h+.035,b.z,b.w+.045,.08,b.w+.045,0x44617c);
      tile(b.x,b.h+.12,b.z,b.w*.75,.12,b.w*.75,0x17273c);
      if(b.h>4.4 && b.index%3===0){
        tile(b.x,b.h+.26,b.z,b.w*.43,.3,b.w*.43,0x293e55);
        tile(b.x,b.h+.72,b.z,.05,.88,.05,0x8da9ca);
        tile(b.x,b.h+1.16,b.z,.13,.13,.13,b.district.color);
      }
    }
    const staticMesh=new T.InstancedMesh(geometry,basic,parts.length);
    parts.forEach(([m,c],i)=>{staticMesh.setMatrixAt(i,m);staticMesh.setColorAt(i,c)});
    scene.add(staticMesh);
    const outline=new T.LineSegments(new T.EdgesGeometry(geometry),new T.LineBasicMaterial({color:0xffffff}));
    outline.visible=false;scene.add(outline);
    const hoverLine=new T.LineSegments(new T.EdgesGeometry(geometry),new T.LineBasicMaterial({color:0xffffff}));
    hoverLine.visible=false;scene.add(hoverLine);
    // The hovered tower is outlined and lit up; paint() redraws every colour, so it forgets the old one.
    let lit=-1;const litWas=new T.Color();
    function hover(b){
      if(lit>=0&&lit<buildings.count){buildings.setColorAt(lit,litWas);buildings.instanceColor.needsUpdate=true}
      lit=-1;hoverLine.visible=!!b;
      if(!b)return;
      hoverLine.position.set(b.x,b.h*.5,b.z);hoverLine.scale.set(b.w+.16,b.h+.32,b.w+.16);
      if(b.index<buildings.count){
        lit=b.index;buildings.getColorAt(lit,litWas);
        buildings.setColorAt(lit,litWas.clone().lerp(new T.Color(0xffffff),.45));buildings.instanceColor.needsUpdate=true;
      }
    }
    const lines=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({vertexColors:true,transparent:true,opacity:.64}));
    const dots=new T.InstancedMesh(new T.OctahedronGeometry(.118,1),basic,160);
    dots.frustumCulled=false;
    dots.instanceMatrix.setUsage(T.DynamicDrawUsage);
    scene.add(lines,dots);
    let paths=[];
    function paint(mode,pick,trace){
      lit=-1;
      const visible=trace?.towers||blocks;
      buildings.count=visible.length;
      staticMesh.visible=!trace;
      for(const b of visible){
        buildings.setMatrixAt(b.index,new T.Matrix4().makeScale(b.w,b.h,b.w).setPosition(b.x,b.h/2,b.z));
        const color=trace ? b.district.color : mode==="issues" ? (b.issues.length?0xff626e:0x4a667e)
          : mode==="changes" ? (b.changed?0x68ffae:b.impact?0xffbd65:0x49617a) : b.district.color;
        const c=new T.Color(trace ? (pick===b?0x7dffcf:b.district.color) :color);
        if(!trace && pick && b!==pick && !pick.links.has(b) && !b.links.has(pick))c.multiplyScalar(.24);
        buildings.setColorAt(b.index,c);
      }
      buildings.instanceMatrix.needsUpdate=true;
      buildings.computeBoundingSphere();
      buildings.instanceColor.needsUpdate=true;
      outline.visible=!!pick;
      if(pick){
        outline.position.set(pick.x,pick.h*.5,pick.z);
        outline.scale.set(pick.w+.08,pick.h+.25,pick.w+.08);
      }
      const shown=trace ? trace.links : pick ? roads.filter(r=>r.a===pick||r.b===pick) : roads.filter(r=>r.a.district!==r.b.district);
      const positions=[],colors=[];
      paths=(shown.length||pick?shown:roads).slice(0,32).map(({a,b,http},i)=>{
        const col=new T.Color(trace||http?0x62ffdf:0x83baff);
        const top=Math.max(a.h,b.h)+Math.min(11,Math.hypot(a.x-b.x,a.z-b.z)*.46);
        const curve=new T.QuadraticBezierCurve3(vec(a.x,a.h+.22,a.z),vec((a.x+b.x)/2,top,(a.z+b.z)/2),vec(b.x,b.h+.22,b.z));
        const points=curve.getSpacedPoints(40);
        for(let n=1;n<points.length;n++){
          positions.push(...points[n-1].toArray(),...points[n].toArray());
          colors.push(col.r,col.g,col.b,col.r,col.g,col.b);
        }
        dots.setColorAt(i,col);
        return points;
      });
      lines.geometry.dispose();
      lines.geometry=new T.BufferGeometry();
      lines.geometry.setAttribute("position",new T.Float32BufferAttribute(positions,3));
      lines.geometry.setAttribute("color",new T.Float32BufferAttribute(colors,3));
      // Street lights follow the routes between linked districts.
      if(!trace)for(const {a,b} of roads){
        if(paths.length>=160)break;
        if(a.district===b.district || (pick && a!==pick && b!==pick))continue;
        const start=a.district,end=b.district;
        const x=start.x+(end.x>=start.x?6:-6),z=end.z+(start.z>=end.z?6:-6);
        const route=[vec(x,-.18,start.z),vec(x,-.18,z),vec(end.x,-.18,z)];
        dots.setColorAt(paths.length,new T.Color(paths.length%3?0x5fffd7:0xffcd87));
        paths.push(new T.CatmullRomCurve3(route,false,"catmullrom",0).getSpacedPoints(40));
      }
      dots.count=paths.length;
      if(dots.instanceColor)dots.instanceColor.needsUpdate=true;
    }
    const m=new T.Matrix4(),tmp=vec();
    function render(t){
      paths.forEach((path,i)=>{
        const f=((t*(.00019+i%4*.00003)+i*.618)%1)*40,k=Math.floor(f);
        tmp.copy(path[k]).lerp(path[k+1],f-k);
        dots.setMatrixAt(i,m.makeTranslation(tmp.x,tmp.y,tmp.z));
      });
      dots.instanceMatrix.needsUpdate=true;
      renderer.render(scene,camera);
    }
    return {scene,camera,renderer,buildings,paint,render,hover};
  }

  let active;
  function open(){
    if(active?.isConnected)return;
    window.keelChange?.close();
    K.applyView("map"); // suspend the regular WebGL view while exploring the city
    const dialog=active=document.createElement("dialog");
    dialog.id="city";dialog.setAttribute("aria-label","Keel Skyline");
    dialog.innerHTML=`<canvas aria-label="Drag to orbit, scroll to zoom, or find a building using search"></canvas>
      <div class="city-labels"></div>
      <header><div class="city-brand"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 26V13l8-4v17m1 0V6l9-4v24m2 0V13l8 4v9M1 29h30"/></svg>
        <div><strong>Keel Skyline</strong><small></small></div></div>
        <div class="city-search"><input type="search" placeholder="Find a file or function…" aria-label="Find a file or function"><div hidden></div></div>
        <button data-exit>Exit skyline</button>
      </header>
      <nav><button data-mode="districts">Districts</button><button data-mode="issues">Issues</button>
        <button data-mode="changes">PR impact</button></nav>
      <section class="city-drawer" hidden></section>
      <div class="city-guide"></div>
      <div class="city-tip" hidden></div>
      <div class="city-loading" role="status">Building the skyline…</div>
      <footer><div><strong></strong><small></small></div>
        <div class="city-controls"><button data-flight>Fly through</button>
        <button data-home title="Return to overview">Fit</button><button data-plus aria-label="Zoom in">+</button><button data-minus aria-label="Zoom out">−</button>
        <button data-pause></button></div></footer>`;
    document.body.append(dialog);dialog.showModal();
    const $=q=>dialog.querySelector(q),canvas=$("canvas"),drawer=$(".city-drawer"),search=$("input");
    $(".city-brand small").textContent=G.meta.name;
    const data=model(),{districts,blocks,roads,owner}=data;
    const link=new URL(location.href);
    const finish=()=>{
      dialog.remove();
      if(link.searchParams.get("view")==="city"){
        const url=new URL(location.href);
        url.searchParams.set("view","map");
        history.replaceState(history.state,"",url);
      }
    };
    $("[data-exit]").onclick=()=>dialog.close();
    dialog.onclose=finish;
    if(!blocks.length){$(".city-guide").textContent="No mapped units to display.";return}
    let world;
    try{world=sceneFor(canvas,data)}
    catch(err){$(".city-guide").textContent="Keel Skyline needs WebGL 2. Try a browser with graphics acceleration.";console.warn(err);return}
    const {camera,renderer,buildings,scene}=world;
    const reduced=document.body.classList.contains("motion")||matchMedia("(prefers-reduced-motion: reduce)").matches;
    let paused=reduced,mode="districts",pick=null,frame=0,prev=0,time=0,drag,flight=0,flightAt=0;
    let w,h,span,dirty=true,move=null;
    // Aim at the middle of the occupied districts; a project with few folders is not centred on the first one.
    const xs=districts.map(d=>d.x),zs=districts.map(d=>d.z);
    const cx=(Math.min(...xs)+Math.max(...xs))/2,cz=(Math.min(...zs)+Math.max(...zs))/2;
    const cam={angle:.54,tilt:.66,x:cx,y:1.8,z:cz,zoom:1};
    let hovered=null,hoverEvent=null;
    const tip=$(".city-tip");
    const point=vec(),ray=new T.Raycaster();
    const labels=districts.map(d=>{
      const btn=document.createElement("button");
      btn.textContent=d.label;btn.hidden=true;btn.style.setProperty("--district",hex(d.color));
      btn.title=d.label+" · "+number(d.size)+" units";
      btn.onclick=()=>{stopFlight();visit(d)};
      $(".city-labels").append(btn);
      return {btn,d,highest:Math.max(...d.blocks.map(b=>b.h))};
    });
    function position(){
      const {angle,tilt,x,y,z,zoom}=cam;
      camera.position.set(x+70*Math.sin(angle),y+70*Math.tan(tilt),z+70*Math.cos(angle));
      camera.lookAt(x,y,z);
      camera.left=-span/2;camera.right=span/2;
      camera.top=span*h/w/2;camera.bottom=-camera.top;
      camera.zoom=zoom;camera.updateProjectionMatrix();camera.updateMatrixWorld();
      const occupied=[];
      for(const {btn,d,highest} of labels){
        point.set(d.x,highest+.6,d.z).project(camera);
        const x=(point.x+1)*w/2,y=(1-point.y)*h/2;
        const narrow=w<=520,edge=narrow?40:66;
        const visible=!pick && y>115&&y<h-95&&x>edge&&x<w-edge&&!occupied.some(p=>Math.abs(x-p.x)<(narrow?96:155)&&Math.abs(y-p.y)<(narrow?34:42));
        btn.hidden=!visible;
        if(visible){
          occupied.push({x,y});
          btn.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px) translate(-50%,-100%)';
        }
      }
      if(trace)for(const b of trace.towers){
        point.set(b.x,b.h+.6,b.z).project(camera);
        const x=(point.x+1)*w/2,y=(1-point.y)*h/2;
        b.btn.style.transform='translate('+Math.round(x)+'px,'+Math.round(y)+'px) translate(-50%,-100%)';
      }
      dirty=false;
    }
    function wake(){if(!frame&&!document.hidden&&dialog.open)frame=requestAnimationFrame(tick)}
    function tick(t){
      frame=0;
      const dt=Math.max(0,Math.min(50,t-(prev||t)));prev=t;
      if(!w||!h)return;
      if(!paused)time+=dt;
      if(flight && t>=flightAt){
        const d=districts[(flight-1)%districts.length];
        flight++;flightAt=t+4100;
        visit(d,1900);
      }
      if(move){
        const u=clamp((t-move.t)/move.ms,0,1),v=u*u*(3-2*u);
        for(const key in move.to)cam[key]=move.from[key]+(move.to[key]-move.from[key])*v;
        if(u===1)move=null;
        dirty=true;
      }
      if(dirty)position();
      world.render(time);
      $(".city-loading")?.remove();
      if(!paused||move||flight)wake();
    }
    function fly(to,ms=660){
      if(reduced){Object.assign(cam,to);dirty=true}
      else move={from:{...cam},to,t:performance.now(),ms};
      wake();
    }
    function paint(){
      world.paint(mode,pick,trace);dirty=true;wake();
      if(hovered)world.hover(hovered!==pick?hovered:null);
      for(const b of dialog.querySelectorAll("[data-mode]"))b.setAttribute("aria-pressed",String(b.dataset.mode===mode));
      $("footer strong").textContent=number(blocks.length)+" buildings · "+number(G.nodes.length)+" units";
      $("footer small").textContent=mode==="issues"?"Red towers have reported issues":mode==="changes"?"Green changed · Amber impacted":"Height = units · Lights = sampled code links";
      $(".city-guide").textContent=pick?"": "Drag to orbit · Scroll to zoom · Select a tower";
      if(trace){
        $("footer strong").textContent=trace.ids.length+" units · Inferred path";
        $("footer small").textContent="Select a step to explore branches";
      } else if(mode==="changes"&&!pick){
        $(".city-guide").textContent=G.diff ? G.diff.base+" → "+G.diff.head+" · "+G.diff.changed.length+" changed · "+G.diff.impacted.length+" affected" : "No comparison loaded. Compare branches in PR map.";
        $("footer small").textContent=G.diff?"Green changed · Amber impacted":"Open PR map to compare branches";
      }
    }
    function resetPick(){clearTrace();pick=null;drawer.hidden=true;paint()}
    function visit(d,ms){
      if(pick||!drawer.hidden)resetPick();
      fly({x:d.x,y:2.4,z:d.z,zoom:Math.min(3.5,span/Math.max(18,16*w/h)),angle:cam.angle+.37,tilt:.57},ms);
      $(".city-guide").textContent=d.label+" · "+number(d.size)+" units";
    }
    function stopFlight(){flight=0;move=null;$("[data-flight]").textContent="Fly through"}
    function home(){
      stopFlight();resetPick();
      fly({angle:.54+Math.round((cam.angle-.54)/(2*Math.PI))*2*Math.PI,tilt:.66,x:cx,y:1.8,z:cz,zoom:1});
    }
    function zoom(factor){stopFlight();fly({zoom:clamp(cam.zoom*factor,.6,10)},240)}
    const title=b=>b.files.length===1?b.files[0][0].split("/").pop():b.district.label+" · "+b.files.length+" files";
    const index=pathIndex();
    let trace=null;
    const markers=document.createElement("div");
    markers.className="city-steps";dialog.append(markers);
    function clearTrace(){
      trace=null;markers.replaceChildren();dialog.classList.remove("tracing");
    }
    function pathCamera(){
      const mobile=w<=700;
      const usable=mobile?w-36:w-Math.min(340,w*.34)-80;
      const across=Math.max(10,trace.towers.length*4.3);
      const units=Math.max(across/usable,10/(h*(mobile?.42:.65)));
      markers.classList.toggle("compact",4.3/units<146);
      const angle=.12;
      const shift=mobile?0:(w-usable)*.5*units;
      fly({x:shift*Math.cos(angle),z:-shift*Math.sin(angle),angle,tilt:.53,
        y:1.8-(mobile?h*.15*units:0),zoom:span/(w*units)},440);
    }
    function showPath(path,focus,origin){
      stopFlight();drawer.hidden=false;
      const towers=path.ids.map((id,i)=>{
        const original=owner.get(id);
        return {x:(i-(path.ids.length-1)/2)*4.3,z:i%2?.65:-.65,h:2.8,w:1.75,index:i,
          district:original.district,label:K.byId.get(id).name};
      });
      const links=path.edges.map((e,i)=>({a:towers[i],b:towers[i+1],http:e.kind==="http"}));
      trace={...path,towers,links,origin};
      dialog.classList.add("tracing");
      markers.replaceChildren();
      for(const [i,tower] of towers.entries()){
        const btn=document.createElement("button");
        btn.innerHTML=`<b>${i+1}</b><span>${esc(tower.label)}</span>`;
        btn.title=tower.label;btn.onclick=()=>selectStep(i);
        tower.btn=btn;markers.append(btn);
      }
      drawer.innerHTML=`<button data-back aria-label="Show whole city">×</button>
        <small>ISOLATED PATH · ${towers.length} ${towers.length===1?"UNIT":"STEPS"}</small>
        <button data-return>← Back to building</button>
        <div class="city-step-detail"></div><div class="city-list"></div>`;
      $("[data-back]").onclick=home;
      $("[data-return]").onclick=()=>inspect(owner.get(origin.id),"",origin);
      const list=$(".city-list");
      for(const [i,id] of path.ids.entries()){
        const n=K.byId.get(id);
        const row=document.createElement("button");
        row.innerHTML=`<small>${i+1} · ${i?esc(path.edges[i-1].kind):"Start"}</small>${esc(n.name)}`;
        row.onclick=()=>selectStep(i);list.append(row);
      }
      selectStep(Math.max(0,path.ids.indexOf(focus)));
      pathCamera();
    }
    function selectStep(i) {
      const n=K.byId.get(trace.ids[i]);
      pick=trace.towers[i];
      trace.towers.forEach((tower,j)=>{
        tower.btn.setAttribute("aria-pressed",String(i===j));
        $(".city-list").children[j].setAttribute("aria-pressed",String(i===j));
      });
      paint();
      const detail=$(".city-step-detail");
      detail.innerHTML=`<h2>${esc(n.name)}</h2><p>${esc(n.file||n.kind)}${n.line?":"+n.line:""}</p>
        ${trace.ids.length===1?"<p>No incoming or outgoing links mapped.</p>":""}
        <button data-open-unit>Open unit</button>`;
      if(G.diff){
        const status=document.createElement("p");
        status.textContent=n.change==="removed"?"Removed in this comparison. Current links unavailable.":n.change?"Change · "+n.change:n.impacted?"Affected by this change":"Unchanged";
        detail.prepend(status);
      }
      const finding=owner.get(n.id).issues.find(f=>f.node===n.id);
      if(finding)guide(detail,finding);
      $("[data-open-unit]").onclick=()=>{dialog.close();K.select(n.id,{fly:true})};
      for(const back of [true,false]){
        const choices=index.options(trace.ids,i,back),current=trace.edges[back?i-1:i];
        if(!choices.length||(choices.length===1&&choices[0]===current))continue;
        const label=document.createElement("label"),select=document.createElement("select");
        label.textContent=back?"Caller":"Destination";
        if(!current)select.add(new Option("Choose a link…",""));
        choices.forEach((edge,j)=>{
          const target=K.byId.get(back?edge.source:edge.target);
          const opt=new Option(edge.kind+" · "+target.name,String(j));
          opt.title=target.file||target.name;select.add(opt);
          if(edge===current)opt.selected=true;
        });
        select.onchange=()=>{
          if(select.value==="")return;
          const changed=index.branch(trace,i,back,choices[Number(select.value)]);
          showPath(changed,n.id,trace.origin);
        };
        label.append(select);detail.append(label);
      }
      drawer.scrollTop=0;
    }
    function isolate(n,edge){
      showPath(index.route(n,edge),n.id,n);
    }

    function guide(el,f){
      const aside=document.createElement("section");
      aside.className="city-help";
      aside.innerHTML=`<strong><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3v6M3 16H1m30 0h-2" stroke="currentColor" stroke-width="2"/><circle cx="16" cy="3" r="2" fill="currentColor"/><rect x="3" y="8" width="26" height="20" rx="8" fill="currentColor"/><rect x="7" y="12" width="18" height="11" rx="5" fill="#092631"/><path d="M12 16v3m8-3v3" stroke="currentColor" stroke-width="2"/></svg>Keel guide · ${esc(f.severity)}</strong>
        <p>${esc(f.title)}</p><details><summary>How to fix</summary>${esc(f.fix||f.plain||"Open the issue to inspect the code.")}</details>
        <button>Review issue</button>`;
      aside.querySelector("button").onclick=()=>{dialog.close();K.showIssue(f)};
      el.append(aside);
    }
    function primary(b){
      const found=b.issues[0];
      if(mode==="issues"&&found)return K.byId.get(found.node);
      if(mode==="changes"){
        const changed=b.nodes.find(n=>n.change)||b.nodes.find(n=>n.impacted);
        if(changed)return changed;
      }
      return b.nodes.find(n=>n.kind==="endpoint") || b.nodes.reduce((a,n)=>index.degree(n)>index.degree(a)?n:a);
    }
    function inspect(b,query="",chosen=null){
      clearTrace();stopFlight();pick=b;paint();
      drawer.hidden=false;
      const linked=roads.filter(r=>r.a===b||r.b===b);
      drawer.innerHTML=`<button data-back aria-label="Back to skyline">×</button>
        <small>${esc(b.district.label)}</small><h2>${esc(title(b))}</h2>
        <p>${number(b.nodes.length)} units · ${b.issues.length} issues</p>
        <div class="city-list"></div>`;
      $("[data-back]").onclick=home;
      const list=$(".city-list");
      function section(text){
        const heading=document.createElement("h3");heading.textContent=text;list.append(heading);
      }
      function row(text,sub,action){
        const b=document.createElement("button");
        b.textContent=text;
        const label=document.createElement("small");label.textContent=sub;b.append(label);
        b.onclick=action;list.append(b);return b;
      }
      const start=chosen||primary(b);
      const pathBtn=document.createElement("button");pathBtn.dataset.trace="";
      pathBtn.textContent="Show path · "+start.name;pathBtn.onclick=()=>isolate(start);
      list.append(pathBtn);
      if(b.issues.length)guide(list,b.issues[0]);
      const show=n=>{dialog.close();K.select(n.id,{fly:true})};
      if(chosen)row("Open "+chosen.name,chosen.file||chosen.kind,()=>show(chosen));
      if(b.issues.length){
        section("Issues");
        for(const f of b.issues)row(f.title,f.severity+" · "+f.category,()=>{dialog.close();K.showIssue(f)});
      }
      section("Units");
      const nodes=[...b.nodes].sort((a,b)=>Number(matches(b,query))-Number(matches(a,query)));
      let offset=0;
      function more(){
        for(const n of nodes.slice(offset,offset+24)){
          const wrap=document.createElement("div");wrap.className="city-unit";
          const item=row(n.name,n.kind+" · "+(n.file||n.name),()=>show(n));
          const path=document.createElement("button");path.textContent="Path";path.title="Show only this path";
          path.onclick=()=>isolate(n);wrap.append(item,path);list.append(wrap);
        }
        offset+=24;
        if(offset<nodes.length){
          const next=document.createElement("button");next.textContent="Show more";next.onclick=()=>{next.remove();more()};list.append(next);
        }
      }
      more();
      if(linked.length){
        section("Connections");
        for(const r of linked){
          const other=r.a===b?r.b:r.a;
          row((r.a===b?"To ":"From ")+title(other),r.count+" links · Trace one path",()=>isolate(K.byId.get(r.edge.source),r.edge));
        }
      }
      drawer.scrollTop=0;
      const shift=w>700?5:0;
      fly({tilt:Math.max(.86,cam.tilt),x:b.x+shift*Math.cos(cam.angle),z:b.z-shift*Math.sin(cam.angle),y:b.h*.5-(w<=700?2:0),zoom:clamp(span/Math.max(22,(b.h+10)*w/h),1,7)});
    }
    const matches=(n,q)=>q&&(n.name+" "+(n.file||"")).toLowerCase().includes(q);
    const results=$(".city-search div");
    search.oninput=()=>{
      const q=search.value.trim().toLowerCase();results.replaceChildren();results.hidden=!q;
      if(!q)return;
      for(const n of G.nodes){
        if(!matches(n,q))continue;
        const b=document.createElement("button");b.textContent=n.name;b.title=n.file||n.name;
        const sub=document.createElement("small");sub.textContent=n.file||n.kind;b.append(sub);
        b.onclick=()=>{results.hidden=true;search.value="";inspect(owner.get(n.id),q,n)};
        results.append(b);
        if(results.childElementCount>=8)break;
      }
      if(!results.childElementCount)results.textContent="No matches";
    };
    dialog.addEventListener("pointerdown",e=>{if(!e.target.closest(".city-search"))results.hidden=true});
    dialog.addEventListener("keydown",e=>{
      e.stopPropagation();
      if(e.key==="Enter"&&e.target===search&&!results.hidden)results.firstElementChild?.click();
      if(e.key==="Escape"&&(!results.hidden||pick||flight||!drawer.hidden)){
        e.preventDefault();if(!results.hidden)results.hidden=true;else home();
      }
    });
    for(const btn of dialog.querySelectorAll("[data-mode]"))btn.onclick=()=>{
      mode=btn.dataset.mode;home();
      if(mode==="changes"&&!G.diff){
        drawer.hidden=false;
        drawer.innerHTML='<button data-back aria-label="Close">×</button><h2>Compare branches</h2><p>This map has no base revision. Choose a comparison in PR map or generate one locally.</p><pre>keel analyze . --base main --serve</pre><button data-review>Open PR map</button>';
        $("[data-back]").onclick=()=>{mode="districts";home()};
        $("[data-review]").onclick=()=>{dialog.close();K.goTab("impact")};
      }
    };
    $("[data-home]").onclick=()=>trace?pathCamera():home();
    $("[data-plus]").onclick=()=>zoom(1.35);
    $("[data-minus]").onclick=()=>zoom(1/1.35);
    $("[data-flight]").onclick=()=>{
      if(flight){stopFlight();return}
      resetPick();flight=1;flightAt=0;wake();$("[data-flight]").textContent="Stop flight";
    };
    const pause=$("[data-pause]");
    pause.textContent=paused?"Play":"Pause";
    pause.onclick=()=>{paused=!paused;if(paused)stopFlight();pause.textContent=paused?"Play":"Pause";wake()};
    canvas.onwheel=e=>{
      e.preventDefault();stopFlight();
      cam.zoom=clamp(cam.zoom*Math.exp(-e.deltaY*.0013),.6,10);
      dirty=true;wake();
    };
    canvas.oncontextmenu=e=>e.preventDefault();
    function hitAt(e){
      const rect=canvas.getBoundingClientRect();
      ray.setFromCamera({x:2*(e.clientX-rect.left)/w-1,y:1-2*(e.clientY-rect.top)/h},camera);
      return ray.intersectObject(buildings)[0];
    }
    function setHover(b,e){
      canvas.style.cursor=b?"pointer":"";
      if(b!==hovered){hovered=b;world.hover(b&&b!==pick?b:null);dirty=true;wake()}
      tip.hidden=!b;
      if(!b)return;
      const units=trace?"Step "+(b.index+1):number(b.nodes.length)+" units"+(b.issues.length?" · "+b.issues.length+" issues":"");
      tip.innerHTML="<strong>"+esc(trace?b.label:title(b))+"</strong><small>"+esc(units)+"</small>";
      const x=Math.min(e.clientX+14,innerWidth-tip.offsetWidth-8),y=Math.min(e.clientY+16,innerHeight-tip.offsetHeight-8);
      tip.style.transform="translate("+Math.round(x)+"px,"+Math.round(y)+"px)";
    }
    function hoverTest(){
      const e=hoverEvent;hoverEvent=null;
      if(!e||drag||!w)return;
      const hit=hitAt(e);
      setHover(hit?(trace?trace.towers[hit.instanceId]:blocks[hit.instanceId]):null,e);
    }
    canvas.onpointerleave=()=>{hoverEvent=null;setHover(null)};
    canvas.onpointerdown=e=>{
      setHover(null);
      stopFlight();canvas.setPointerCapture(e.pointerId);
      drag={x:e.clientX,y:e.clientY,start:{...cam},pan:e.button===2||e.shiftKey};
    };
    canvas.onpointermove=e=>{
      if(!drag){
        if(e.pointerType!=="touch"){if(!hoverEvent)requestAnimationFrame(hoverTest);hoverEvent=e}
        return;
      }
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y,s=drag.start;
      if(Math.abs(dx)+Math.abs(dy)>4)drag.moved=true;
      if(!drag.moved)return;
      if(drag.pan){
        const u=span/(cam.zoom*w),v=dy/Math.sin(cam.tilt);
        cam.x=s.x-u*(dx*Math.cos(cam.angle)+v*Math.sin(cam.angle));
        cam.z=s.z-u*(v*Math.cos(cam.angle)-dx*Math.sin(cam.angle));
      }else{
        cam.angle=s.angle-dx*.005;
        cam.tilt=clamp(s.tilt+dy*.004,.2,1.46);
      }
      dirty=true;wake();
    };
    canvas.onpointercancel=()=>{drag=null};
    canvas.onpointerup=e=>{
      const click=drag&&!drag.moved&&!drag.pan;drag=null;
      if(!click)return;
      const hit=hitAt(e);
      if(hit){
        if(trace)selectStep(hit.instanceId);
        else isolate(primary(blocks[hit.instanceId]));
      }else if(pick)home();
    };
    const resize=new ResizeObserver(()=>{
      w=canvas.clientWidth;h=canvas.clientHeight;
      if(!w||!h)return;
      // Phones name a district by its last folder and keep the search box short.
      const narrow=w<=520;
      for(const {btn,d} of labels)btn.textContent=narrow?d.label.split("/").filter(Boolean).pop()||d.label:d.label;
      search.placeholder=narrow?"Search":"Find a file or function…";
      const scale=Math.min(devicePixelRatio,1.6,Math.sqrt(2400000/(w*h)));
      renderer.setPixelRatio(scale);renderer.setSize(w,h,false);
      // Fit the city's width: the widest district corner at the home angle, with a margin.
      // Wide screens keep more margin for tall towers and the header and never zoom out past the old frame.
      let reach=0;
      for(const d of districts)for(const sx of [-6,6])for(const sz of [-6,6])
        reach=Math.max(reach,Math.abs((d.x+sx-cx)*Math.cos(.54)-(d.z+sz-cz)*Math.sin(.54)));
      span=w<h?clamp(reach*2.12,24,52):Math.min(Math.max(52,39*w/h)*(districts.length===1?.47:1),Math.max(24,reach*2.6));
      if(trace)pathCamera();
      dirty=true;wake();
    });
    resize.observe(canvas);
    dialog.onclose=()=>{
      resize.disconnect();cancelAnimationFrame(frame);document.removeEventListener("visibilitychange",wake);
      scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose();if(o.isInstancedMesh)o.dispose()});
      renderer.dispose();renderer.forceContextLoss();finish();
    };
    document.addEventListener("visibilitychange",wake);
    if(G.diff)mode="changes";
    paint();
    if(mode==="districts"&&!localStorage.getItem("keel.city.lights")){
      localStorage.setItem("keel.city.lights","1");
      $(".city-guide").textContent="Moving lights sample links found in the code. They are not live traffic.";
    }
  }
  window.keelCity={open};
  if(new URLSearchParams(location.search).get("view")==="city")open();
})();
