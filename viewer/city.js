// The city uses the offline map only. Roads show inferred connections, not telemetry.
(() => {
  const T = window.HV.THREE, K = window.keel, G = window.KEEL;
  const palette = [0x60e8ce,0x76baff,0xb399ff,0x54d8f5,0xffc687,0x83b5ff,0x69dac9,0xaeabff,0x8ec3e7];
  const slots = [[0,0],[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]];
  const number = n => n.toLocaleString();
  const plural=(n,one,many=one+"s")=>number(n)+" "+(n===1?one:many);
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
    // Index both ends of a finding, once per unit, building and district. An isolated
    // path can then flag the exact step without inheriting the rest of its file's issues.
    const byUnit=new Map(),priority={high:3,medium:2,low:1};
    const signals=window.keelChange.review.filter(x=>!x.finding);
    const allIssues=[...(G.findings||[]),...signals];
    const byFile=new Map(blocks.flatMap(b=>b.files.map(([file])=>[file,b])));
    let current;
    function setIssues(rows=allIssues){
      if(current===rows)return false;
      current=rows;
      byUnit.clear();
      for(const b of blocks)b.issues=[];
      const issues=[...rows].sort((a,b)=>priority[b.severity]-priority[a.severity]);
      for(const d of districts)d.issues=new Set();
      for(const f of issues){
        const targets=new Set();
        for(const id of new Set([f.node,f.cause])){
          if(!owner.has(id))continue;
          if(!byUnit.has(id))byUnit.set(id,[]);
          byUnit.get(id).push(f);
          targets.add(owner.get(id));
        }
        if(!targets.size&&byFile.has(f.file))targets.add(byFile.get(f.file));
        for(const b of targets){b.issues.push(f);b.district.issues.add(f)}
      }
      return true;
    }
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
    const data={blocks,districts,roads,owner,byUnit,setIssues};
    data.packages=packageModel(data);
    return data;
  }

  // Packages come from package.json, pyproject and requirements files. A pipe counts files that import the
  // other package; a tank is an outside library, as tall as the number of files that import it.
  function packageModel({districts,owner}){
    const P=G.packages;
    if(!P?.local?.length||districts.length<1)return null;
    const dirs=new Map(P.local.map(p=>[p.dir,{...p,units:0,count:new Map(),district:null}]));
    for(const n of G.nodes){
      const b=owner.get(n.id);
      if(!n.file||!b)continue;
      let d=n.file,pkg=null;
      for(;;){const i=d.lastIndexOf("/");d=i<0?"":d.slice(0,i);pkg=dirs.get(d);if(pkg||!d)break}
      if(!pkg)continue;
      pkg.units++;pkg.count.set(b.district,(pkg.count.get(b.district)||0)+1);
    }
    const local=[...dirs.values()],byName=new Map(local.map(p=>[p.name,p]));
    for(const p of local){
      let best=0;
      for(const [d,c] of p.count)if(c>best){best=c;p.district=d}
    }
    for(const d of districts){d.packages=local.filter(p=>p.district===d).sort((a,b)=>b.units-a.units);d.inner=0}
    const pipes=new Map();
    for(const p of local)for(const [name,files] of Object.entries(p.uses||{})){
      const q=byName.get(name);
      if(!q?.district||!p.district)continue;
      if(q.district===p.district){p.district.inner+=files;continue}
      const key=q.district.label+"\u2192"+p.district.label;
      if(!pipes.has(key))pipes.set(key,{from:q.district,to:p.district,files:0,pairs:[]});
      const pipe=pipes.get(key);pipe.files+=files;pipe.pairs.push({from:q.name,to:p.name,files});
    }
    const xs=districts.map(d=>d.x),zs=districts.map(d=>d.z);
    const yard={x:Math.min(...xs)-13,z:(Math.min(...zs)+Math.max(...zs))/2,label:"Outside libraries",color:0xffb86b,yard:true,blocks:[]};
    // The most used libraries get a tank, and so does every library with a known vulnerability.
    const all=P.libraries||[];
    let shown=all.slice(0,18);
    const risky=all.filter(l=>l.advisories?.length&&!shown.includes(l)).slice(0,12);
    if(risky.length)shown=[...shown.slice(0,Math.max(6,18-risky.length)),...risky];
    const tanks=shown.map((lib,i)=>{
      const col=i%3,row=Math.floor(i/3);
      const users=new Map();
      for(const [name,files] of Object.entries(lib.usedBy||{})){
        const d=byName.get(name)?.district;
        if(d)users.set(d,(users.get(d)||0)+files);
      }
      const rows=Math.ceil(shown.length/3);
      return {lib,index:i,x:yard.x+(col-1)*3.4,z:yard.z+(row-(rows-1)/2)*Math.min(1.85,10/rows),r:.42+.3*Math.min(1,Math.sqrt(lib.files/(all[0]?.files||1))),
        h:.7+Math.log2(lib.files+1)*.62,vulnerable:!!lib.advisories?.length,
        color:lib.advisories?.length?0xff4f5e:lib.role==="test"?0x8a96a8:lib.ecosystem==="pypi"?0x7cc4ff:0xff8f6b,
        users:[...users].sort((a,b)=>b[1]-a[1])};
    });
    for(const p of pipes.values())p.pairs.sort((a,b)=>b.files-a.files);
    return {local,byName,pipes:[...pipes.values()].sort((a,b)=>b.files-a.files),yard,tanks,
      libraries:all,total:P.librariesTotal||all.length,unused:P.declaredUnused||0,
      advisories:P.advisories||[],audited:P.audited||[]};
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
    const {blocks,districts,roads,packages:pm}=data;
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,230);
    const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
    const geometry=new T.BoxGeometry(), basic=new T.MeshBasicMaterial();
    const buildings=towers(blocks);
    scene.add(buildings);
    const parts=[],edges=[];
    function tile(x,y,z,w,h,d,color){
      parts.push([new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z),new T.Color(color)]);
    }
    const grid=new T.GridHelper(160,160,0x233850,0x152a43);
    grid.position.y=-1.1;scene.add(grid);
    for(const d of districts){
      tile(d.x,-.59,d.z,11.95,.56,11.95,0x101c2d);
      tile(d.x,-.16,d.z,10.8,.29,10.8,0x21354c);
      for(const sign of [-1,1]){
        edges.push(parts.length);tile(d.x+sign*5.42,-.06,d.z,.04,.055,10.86,d.color);
        edges.push(parts.length);tile(d.x,-.06,d.z+sign*5.42,10.86,.055,.04,d.color);
        for(let j=-5;j<=5;j++){
          tile(d.x+sign*5.82,-.28,d.z+j,.04,.04,.48,0x697c90);
          tile(d.x+j,-.28,d.z+sign*5.82,.48,.04,.04,0x697c90);
        }
      }
    }
    for(const b of blocks){
      tile(b.x,.035,b.z,b.w+.22,.09,b.w+.22,0x102033);
      b.roof=parts.length;
      tile(b.x,b.h+.035,b.z,b.w+.045,.08,b.w+.045,0x44617c);
      tile(b.x,b.h+.12,b.z,b.w*.75,.12,b.w*.75,0x17273c);
      if(b.h>4.4 && b.index%3===0){
        tile(b.x,b.h+.26,b.z,b.w*.43,.3,b.w*.43,0x293e55);
        tile(b.x,b.h+.72,b.z,.05,.88,.05,0x8da9ca);
        tile(b.x,b.h+1.16,b.z,.13,.13,.13,b.district.color);
      }
      b.roofEnd=parts.length;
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
      const bh=b.shown??b.h;
      hoverLine.position.set(b.x,bh*.5,b.z);hoverLine.scale.set(b.w+.16,bh+.32,b.w+.16);
      if(b.index<buildings.count){
        lit=b.index;buildings.getColorAt(lit,litWas);
        buildings.setColorAt(lit,litWas.clone().lerp(new T.Color(0xffffff),.45));buildings.instanceColor.needsUpdate=true;
      }
    }
    const lines=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({vertexColors:true,transparent:true,opacity:.64}));
    // Journeys: a red ring pulses over each place people get stuck.
    const rings=new T.InstancedMesh(new T.TorusGeometry(1,.09,8,32),new T.MeshBasicMaterial({color:0xff4f5e}),40);
    rings.frustumCulled=false;rings.count=0;rings.instanceMatrix.setUsage(T.DynamicDrawUsage);scene.add(rings);
    let ringAt=[];
    const dots=new T.InstancedMesh(new T.OctahedronGeometry(.118,1),basic,160);
    dots.frustumCulled=false;
    dots.instanceMatrix.setUsage(T.DynamicDrawUsage);
    scene.add(lines,dots);
    // Packages mode: pipes between districts and a yard of library tanks beside the city.
    const plumbing=new T.Group();plumbing.visible=false;scene.add(plumbing);
    let tanks=null;
    if(pm){
      const yard=pm.yard,ground=[];
      const slab=(x,y,z,w,h,d,c)=>ground.push([new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z),new T.Color(c)]);
      slab(yard.x,-.59,yard.z,11.95,.56,11.95,0x14182a);slab(yard.x,-.16,yard.z,10.8,.29,10.8,0x2a2c3f);
      for(const sign of [-1,1]){slab(yard.x+sign*5.42,-.06,yard.z,.04,.055,10.86,yard.color);slab(yard.x,-.06,yard.z+sign*5.42,10.86,.055,.04,yard.color)}
      const pads=new T.InstancedMesh(geometry,basic,ground.length);
      ground.forEach(([m,c],i)=>{pads.setMatrixAt(i,m);pads.setColorAt(i,c)});
      tanks=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,24),new T.MeshBasicMaterial(),Math.max(1,pm.tanks.length));
      const caps=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,24),basic,Math.max(1,pm.tanks.length));
      const bands=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,24),basic,Math.max(1,pm.tanks.length*2));
      pm.tanks.forEach((t,i)=>{
        const c=new T.Color(t.color);
        tanks.setMatrixAt(i,new T.Matrix4().makeScale(t.r,t.h,t.r).setPosition(t.x,t.h/2,t.z));tanks.setColorAt(i,c.clone().multiplyScalar(.42));
        caps.setMatrixAt(i,new T.Matrix4().makeScale(t.r*1.04,.1,t.r*1.04).setPosition(t.x,t.h+.05,t.z));caps.setColorAt(i,c);
        for(const k of [0,1]){
          bands.setMatrixAt(i*2+k,new T.Matrix4().makeScale(t.r*1.06,.07,t.r*1.06).setPosition(t.x,t.h*(.3+k*.38),t.z));
          bands.setColorAt(i*2+k,c.clone().multiplyScalar(.75));
        }
      });
      tanks.count=caps.count=pm.tanks.length;bands.count=pm.tanks.length*2;
      plumbing.add(pads,tanks,caps,bands);
    }
    let paths=[],leaks=[];
    const pipeMaterials=[];
    // A library with a known vulnerability leaks: drops fall from its pipes and pool under its tank.
    const drops=new T.InstancedMesh(new T.SphereGeometry(.1,8,6),new T.MeshBasicMaterial({color:0xff5d6c}),120);
    drops.frustumCulled=false;drops.count=0;drops.instanceMatrix.setUsage(T.DynamicDrawUsage);plumbing.add(drops);
    const puddles=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,24),new T.MeshBasicMaterial({color:0xff3b4f,transparent:true,opacity:.42,depthWrite:false}),40);
    puddles.count=0;plumbing.add(puddles);
    if(pm?.tanks.some(t=>t.vulnerable)){
      const pools=pm.tanks.filter(t=>t.vulnerable);
      const pool=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,28),new T.MeshBasicMaterial({color:0xff3b4f,transparent:true,opacity:.35}),pools.length);
      pools.forEach((t,i)=>pool.setMatrixAt(i,new T.Matrix4().makeScale(t.r*1.9,.02,t.r*1.9).setPosition(t.x,.01,t.z)));
      plumbing.add(pool);
    }
    // Pipes run underground like water mains: down a riser under a manhole, along the street grid with elbow
    // joints, and up into the other district. Each pipe gets its own lane and depth so they do not overlap.
    const STEEL=0x7d93ab,FITTING=0x2b3a4c,LEAK=0xd8414f;
    const joints=new T.InstancedMesh(new T.SphereGeometry(1,12,8),basic,600);joints.count=0;
    const holes=new T.InstancedMesh(new T.CylinderGeometry(1,1,1,20),basic,200);holes.count=0;
    joints.userData.fitting=holes.userData.fitting=true;
    plumbing.add(joints,holes);
    // A see-through layer of earth just under the streets: pipes below it read as underground.
    const earth=new T.Mesh(new T.PlaneGeometry(220,220),new T.MeshBasicMaterial({color:0x06101c,transparent:true,opacity:.55,depthWrite:false}));
    earth.rotation.x=-Math.PI/2;earth.position.y=-.75;earth.material.opacity=.32;plumbing.add(earth);
    // Mains follow the streets between districts (every district sits on a 12-unit grid, so streets run on
    // the half lines). A pipe rises through a manhole at the edge of each district.
    function main(a,b,lane,depth,top=.05,topB=.05){
      const y=-1.3-depth,edge=5.7;
      // the street beside A that faces B, and the street beside B that faces A
      const sx=a.x+(b.x<a.x-.5?-edge:edge)+lane,sz=b.z+(a.z<b.z-.5?-edge:edge)+lane;
      const pts=[vec(sx,top,a.z+lane),vec(sx,y,a.z+lane),vec(sx,y,sz),vec(b.x+lane,y,sz),vec(b.x+lane,topB,sz)];
      const path=new T.CurvePath();
      const corners=[];
      for(let k=1;k<pts.length;k++){
        if(pts[k].distanceTo(pts[k-1])<1e-3)continue;
        path.add(new T.LineCurve3(pts[k-1],pts[k]));
        if(k<pts.length-1)corners.push(pts[k]);
      }
      return {path,corners,ends:[pts[0],pts.at(-1)]};
    }
    function place(m,x,y,z,r,h,color){m.setMatrixAt(m.count,new T.Matrix4().makeScale(r,h??r,r).setPosition(x,y,z));m.setColorAt(m.count,new T.Color(color));m.count++}
    function lay(route,radius,color,opacity,data){
      const material=new T.MeshBasicMaterial({color,transparent:opacity<1,opacity});
      pipeMaterials.push(material);
      const tube=new T.Mesh(new T.TubeGeometry(route.path,Math.max(24,route.path.curves.length*18),radius,8,false),material);
      tube.userData={pipe:true,...data};plumbing.add(tube);
      if(opacity<.3)return;
      for(const c of route.corners)if(joints.count<joints.instanceMatrix.count)place(joints,c.x,c.y,c.z,radius*1.55,null,FITTING);
      for(const e of route.ends)if(e.y<.5&&holes.count<holes.instanceMatrix.count){
        place(holes,e.x,.03,e.z,Math.max(.22,radius*2.2),.05,0x0b1522);
        place(holes,e.x,.06,e.z,Math.max(.14,radius*1.5),.04,color);
      }
    }
    function drawPlumbing(pick){
      for(const o of [...plumbing.children])if(o.userData.pipe){plumbing.remove(o);o.geometry.dispose()}
      for(const m of pipeMaterials)m.dispose();pipeMaterials.length=0;
      joints.count=holes.count=0;
      const flows=[];
      if(!pm)return flows;
      const near=d=>!pick||pick===d;
      const most=pm.pipes[0]?.files||1;
      pm.pipes.slice(0,48).forEach((p,i)=>{
        const on=near(p.from)||near(p.to);
        const route=main(p.from,p.to,((i%7)-3)*.42,(i%4)*.38);
        lay(route,.06+.2*Math.sqrt(p.files/most),on?STEEL:0x34465a,on?.95:.18,{link:p});
        if(on)flows.push({curve:route.path,color:p.from.color});
      });
      const top=pm.tanks[0]?.lib.files||1;
      let k=0;
      for(const t of pm.tanks)for(const [d,files] of t.users.slice(0,t.vulnerable?6:3)){
        if(t.index>=12&&!t.vulnerable||pick&&pick!==d)continue;
        const route=main(t,d,((k%5)-2)*.3,1.6+(k%3)*.3,.05);k++;
        lay(route,(t.vulnerable?.07:.04)+.08*Math.sqrt(files/top),t.vulnerable?LEAK:0x8e7a63,t.vulnerable?1:.7,{tank:t,district:d,files});
        flows.push({curve:route.path,color:t.vulnerable?0xff6b78:t.color,leak:t.vulnerable});
      }
      joints.instanceMatrix.needsUpdate=holes.instanceMatrix.needsUpdate=true;
      if(joints.instanceColor)joints.instanceColor.needsUpdate=true;
      if(holes.instanceColor)holes.instanceColor.needsUpdate=true;
      return flows;
    }
    function paint(mode,pick,trace,focus,journey){
      lit=-1;
      const visible=trace?.towers||blocks;
      buildings.count=visible.length;
      staticMesh.visible=!trace&&mode!=="packages";
      // District edge colors would read as green or amber in Issues and PR impact: keep them plain there.
      const plain=mode==="issues"||mode==="changes";
      if(staticMesh.userData.plain!==plain){
        staticMesh.userData.plain=plain;
        for(const i of edges)staticMesh.setColorAt(i,plain?new T.Color(0x3a4d63):parts[i][1]);
        staticMesh.instanceColor.needsUpdate=true;
      }
      const piping=!trace&&mode==="packages"&&!!pm;
      plumbing.visible=piping;lines.visible=!piping;
      for(const b of visible){
        // Packages mode lowers the towers so the pipes between districts stay in view.
        b.shown=piping?Math.max(.35,b.h*.22):b.h;
        // Stepping through a PR lowers every tower the step did not touch, so the changed ones stand clear.
        if(!trace&&!piping&&mode==="changes"&&focus&&!pick&&!focus.has(b))b.shown=Math.max(.3,b.h*.2);
        // A journey lowers the towers it does not pass through.
        if(!trace&&journey&&!pick&&!journey.towers.has(b))b.shown=Math.max(.3,b.h*.2);
        // In Journeys red means "people get stuck here", so issue roofs stay plain there.
        const alert=!!b.issues.length&&(trace||mode!=="journeys");
        if(!trace&&!piping&&b.alert!==alert){
          b.alert=alert;
          staticMesh.setColorAt(b.roof,b.alert?new T.Color(0xff4057):parts[b.roof][1]);
          staticMesh.instanceColor.needsUpdate=true;
        }
        // Lower the roof and antenna along with towers outside a commit or journey.
        if(!trace&&!piping&&b.roofHeight!==b.shown){
          b.roofHeight=b.shown;
          for(let i=b.roof;i<b.roofEnd;i++){
            const m=parts[i][0].clone();
            m.elements[13]+=b.shown-b.h;
            staticMesh.setMatrixAt(i,m);
          }
          staticMesh.instanceMatrix.needsUpdate=true;
        }
        buildings.setMatrixAt(b.index,new T.Matrix4().makeScale(b.w,b.shown,b.w).setPosition(b.x,b.shown/2,b.z));
        const color=trace ? b.district.color : mode==="issues" ? 0x4a667e
          : mode==="changes" ? (b.changed?0x68ffae:b.impact?0xffbd65:0x49617a) : b.district.color;
        const c=new T.Color(trace ? (pick===b?0x7dffcf:b.district.color) :color);
        if(piping)c.multiplyScalar(pick&&pick.packages&&b.district!==pick?.18:.5);
        else if(!trace&&mode==="changes"&&focus&&!pick)c.set(focus.has(b)?0x68ffae:b.changed||b.impact?0x2a4a40:0x26323f);
        else if(!trace&&journey&&!pick)c.set(journey.stuck.has(b)?0xff5a67:journey.towers.has(b)?0x5fffd7:0x26323f);
        else if(!trace && pick && b!==pick && !pick.links.has(b) && !b.links.has(pick))c.multiplyScalar(.24);
        if(b.issues.length&&(trace||mode==="districts"||mode==="issues"))c.set(0xff455c);
        buildings.setColorAt(b.index,c);
      }
      buildings.instanceMatrix.needsUpdate=true;
      buildings.computeBoundingSphere();
      buildings.instanceColor.needsUpdate=true;
      outline.visible=!!pick&&!piping;
      if(pick&&!piping){
        outline.position.set(pick.x,pick.h*.5,pick.z);
        outline.scale.set(pick.w+.08,pick.h+.25,pick.w+.08);
      }
      const shown=trace ? trace.links : pick ? roads.filter(r=>r.a===pick||r.b===pick)
        : journey ? journey.arcs : roads.filter(r=>r.a.district!==r.b.district);
      // A red ring pulses over each place people get stuck, and in PR impact over each tower with a PR issue.
      ringAt=pick||trace?[]:journey?[...journey.stuck].slice(0,40)
        :mode==="changes"&&G.diff?visible.filter(b=>b.issues.length&&(!focus||focus.has(b))).slice(0,40):[];
      rings.count=ringAt.length;
      const positions=[],colors=[];
      paths=(shown.length||pick||journey?shown:roads).slice(0,journey?80:32).map(({a,b,http,bad},i)=>{
        const col=new T.Color(bad?0xff6b78:trace||http?0x62ffdf:0x83baff);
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
      if(piping){
        // Lights run from the package that is imported to the package that imports it.
        const flows=drawPlumbing(pick?.packages?pick:null);
        paths=flows.slice(0,160).map(({curve,color},i)=>{dots.setColorAt(i,new T.Color(color));return curve.getSpacedPoints(40)});
        leaks=flows.filter(f=>f.leak).flatMap(f=>[.3,.45,.6,.75].map(u=>f.curve.getPointAt(u))).filter(p=>p.y<-1).slice(0,40);
        puddles.count=leaks.length;
        leaks.forEach((p,i)=>puddles.setMatrixAt(i,new T.Matrix4().makeScale(.55,.02,.55).setPosition(p.x,p.y-1.25,p.z)));
        puddles.instanceMatrix.needsUpdate=true;
        dots.count=paths.length;
        if(dots.instanceColor)dots.instanceColor.needsUpdate=true;
        return;
      }
      // Street lights follow the routes between linked districts.
      if(!trace&&!journey)for(const {a,b} of roads){
        if(paths.length>=160)break;
        if(a.district===b.district || (pick && a!==pick && b!==pick))continue;
        const start=a.district,end=b.district;
        const x=start.x+(end.x>=start.x?6:-6),z=end.z+(start.z>=end.z?6:-6);
        const route=[vec(x,-.18,start.z),vec(x,-.18,z),vec(end.x,-.18,z)];
        dots.setColorAt(paths.length,new T.Color(paths.length%3?0x5fffd7:0xffcd87));
        paths.push(new T.CatmullRomCurve3(route,false,"catmullrom",0).getSpacedPoints(40));
      }
      dots.count=paths.length;leaks=[];
      if(dots.instanceColor)dots.instanceColor.needsUpdate=true;
    }
    const m=new T.Matrix4(),tmp=vec();
    function render(t){
      drops.count=plumbing.visible?Math.min(120,leaks.length*3):0;
      for(let i=0;i<drops.count;i++){
        const src=leaks[i%leaks.length],f=(t*.00042+i*.37)%1;
        drops.setMatrixAt(i,m.makeTranslation(src.x+(i%3-1)*.05,src.y-.12-f*f*1.1,src.z));
      }
      if(drops.count)drops.instanceMatrix.needsUpdate=true;
      ringAt.forEach((b,i)=>{
        const k=1+.22*Math.sin(t*.006+i);
        rings.setMatrixAt(i,m.makeRotationX(Math.PI/2).scale(tmp.set(b.w*.9*k,b.w*.9*k,b.w*.9*k)).setPosition(b.x,(b.shown||b.h)+.7,b.z));
      });
      if(rings.count)rings.instanceMatrix.needsUpdate=true;
      paths.forEach((path,i)=>{
        const f=((t*(.00019+i%4*.00003)+i*.618)%1)*40,k=Math.floor(f);
        tmp.copy(path[k]).lerp(path[k+1],f-k);
        dots.setMatrixAt(i,m.makeTranslation(tmp.x,tmp.y,tmp.z));
      });
      dots.instanceMatrix.needsUpdate=true;
      renderer.render(scene,camera);
    }
    return {scene,camera,renderer,buildings,paint,render,hover,tanks,plumbing};
  }

  let active;
  function open(opts={}){
    if(active?.isConnected)return;
    window.keelChange?.close();
    K.graph.pauseAnimation(); // Keep the underlying workspace and its filters intact.
    const dialog=active=document.createElement("dialog");
    dialog.id="city";dialog.setAttribute("aria-label","Keel Skyline");
    dialog.innerHTML=`<canvas aria-label="Drag to orbit, scroll to zoom, or find a building using search"></canvas>
      <div class="city-labels"></div>
      <header><div class="city-brand"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 26V13l8-4v17m1 0V6l9-4v24m2 0V13l8 4v9M1 29h30"/></svg>
        <div><strong>Keel Skyline</strong><small></small></div></div>
        <div class="city-search"><input type="search" placeholder="Find a file or function…" aria-label="Find a file or function"><div hidden></div></div>
        <button class="city-tools" title="Presentation and export" aria-label="Presentation and export" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
        <div class="city-menu" hidden><button data-present>Present map</button><button data-snapshot>Save map as PNG</button><small>Includes visible labels</small></div>
        <button data-exit>Exit skyline</button>
      </header>
      <button data-return-ui>Exit presentation · Esc</button>
      <button data-sheet aria-expanded="false" aria-label="Expand or collapse inspector">Expand</button>
      <nav><button data-mode="districts">Districts</button><button data-mode="issues">Issues</button>
        <button data-mode="changes">${G.diff?"PR impact":"PRs"}</button><button data-mode="journeys">Journeys</button></nav>
      <section class="city-drawer" hidden></section>
      <section class="city-pr" hidden aria-label="What this pull request changed"></section>
      <div class="city-guide"></div>
      <aside class="city-key" aria-label="What the colors mean"></aside>
      <div class="city-tip" hidden></div>
      <div class="city-loading" role="status">Building the skyline…</div>
      <footer><div><strong></strong><small></small></div>
        <div class="city-controls"><button data-flight>Fly through</button>
        <button data-home title="Return to overview">Fit</button><button data-plus aria-label="Zoom in">+</button><button data-minus aria-label="Zoom out">−</button>
        <button data-pause></button></div></footer>`;
    document.body.append(dialog);dialog.showModal();
    const $=q=>dialog.querySelector(q),canvas=$("canvas"),drawer=$(".city-drawer"),search=$("input");
    $(".city-brand small").textContent=G.meta.name;
    const data=model(),{districts,blocks,roads,owner,byUnit}=data,pm=data.packages;
    if(pm){
      const btn=document.createElement("button");btn.dataset.mode="packages";btn.textContent="Packages";
      if(pm.tanks.some(t=>t.vulnerable))btn.classList.add("city-alert");
      $("nav").append(btn);
    }
    const link=new URL(location.href);
    const finish=()=>{
      dialog.remove();
      document.dispatchEvent(new Event("keel:uncover"));
      if(link.searchParams.get("view")==="city"){
        const url=new URL(location.href);
        url.searchParams.set("view",K.state.view);
        url.searchParams.delete("from");
        history.replaceState(history.state,"",url);
      }
    };
    $("[data-exit]").onclick=()=>dialog.close();
    // While a side panel is open, the hint line moves to the top of the panel instead of floating under the city.
    const hintLine=$(".city-guide");
    function syncGuide(){
      const panel=$(".city-pr");
      dialog.classList.toggle("paneled",!panel.hidden);
      if(panel.hidden)return;
      let line=panel.querySelector(".city-pr-status");
      if(!line){line=document.createElement("p");line.className="city-pr-status";line.setAttribute("role","status");(panel.querySelector("h2")||panel.firstChild)?.after(line)}
      line.textContent=hintLine.textContent;line.hidden=!hintLine.textContent;
    }
    new MutationObserver(syncGuide).observe(hintLine,{childList:true,characterData:true,subtree:true});
    new MutationObserver(syncGuide).observe($(".city-pr"),{attributes:true,attributeFilter:["hidden"],childList:true});
    dialog.onclose=finish;
    function unavailable(message){
      $(".city-loading").remove();
      for(const el of dialog.querySelectorAll("nav,footer,.city-tools,.city-search"))el.hidden=true;
      $(".city-guide").textContent=message;
    }
    if(!blocks.length)return unavailable("No mapped units. Check the repository path and exclusions, then run keel analyze again.");
    let world;
    try{world=sceneFor(canvas,data)}
    catch(err){unavailable("Skyline needs WebGL 2. Enable hardware acceleration or exit Skyline to browse the map.");console.warn(err);return}
    const {camera,renderer,buildings,scene}=world;
    const reduced=document.body.classList.contains("motion")||matchMedia("(prefers-reduced-motion: reduce)").matches;
    let paused=reduced,mode="districts",pick=null,frame=0,prev=0,time=0,drag,flight=0,flightAt=0;
    let w,h,span,dirty=true,move=null;
    // Aim at the middle of the occupied districts; a project with few folders is not centred on the first one.
    let cx,cz;
    const plots=()=>mode==="packages"&&pm?[...districts,pm.yard]:districts;
    function center(){
      const ps=plots(),xs=ps.map(d=>d.x),zs=ps.map(d=>d.z);
      cx=(Math.min(...xs)+Math.max(...xs))/2;cz=(Math.min(...zs)+Math.max(...zs))/2;
    }
    center();
    const cam={angle:.54,tilt:.66,x:cx,y:1.8,z:cz,zoom:1};
    let hovered=null,hoverEvent=null;
    const tip=$(".city-tip");
    const point=vec(),ray=new T.Raycaster();
    const labels=[...districts,...(pm?[pm.yard]:[])].map(d=>{
      const btn=document.createElement("button");
      btn.textContent=d.label;btn.hidden=true;btn.style.setProperty("--district",hex(d.color));
      if(d.yard)btn.title="Outside libraries your code uses";
      btn.onclick=()=>{stopFlight();if(d.yard)yardDrawer();else if(mode==="packages")packageDrawer(d);else visit(d)};
      $(".city-labels").append(btn);
      return {btn,d,highest:d.yard?Math.max(2,...pm.tanks.map(t=>t.h)):Math.max(...d.blocks.map(b=>b.h))};
    });
    // An open side panel or drawer covers part of the city. Aim at the middle of what is still open: the view
    // eases aside by half the panel, so what you picked never sits behind it.
    let shift={x:0,y:0},easing=false;
    function covered(){
      const box=canvas.getBoundingClientRect(),out={r:0,b:0};
      for(const el of [$(".city-pr"),drawer]){
        if(el.hidden)continue;
        const rc=el.getBoundingClientRect();
        if(!rc.width||!rc.height)continue;
        if(rc.width<box.width*.6&&rc.left>box.left+box.width*.4)out.r=Math.max(out.r,box.right-rc.left);
        else out.b=Math.max(out.b,box.bottom-rc.top);
      }
      return out;
    }
    let cover={r:0,b:0};
    function position(){
      const {angle,tilt,x,y,z,zoom}=cam;
      cover=covered();
      const goal={x:cover.r/2,y:cover.b/2};
      shift.x+=(goal.x-shift.x)*(reduced?1:.22);shift.y+=(goal.y-shift.y)*(reduced?1:.22);
      easing=Math.abs(goal.x-shift.x)>.5||Math.abs(goal.y-shift.y)>.5;
      if(!easing)shift={...goal};
      const unit=span/w/zoom,offX=shift.x*unit,offY=shift.y*unit;
      camera.position.set(x+70*Math.sin(angle),y+70*Math.tan(tilt),z+70*Math.cos(angle));
      camera.lookAt(x,y,z);
      camera.left=-span/2+offX;camera.right=span/2+offX;
      camera.top=span*h/w/2-offY;camera.bottom=-span*h/w/2-offY;
      camera.zoom=zoom;camera.updateProjectionMatrix();camera.updateMatrixWorld();
      // Labels also keep clear of the color key.
      const occupied=[],key=$(".city-key"),frame=canvas.getBoundingClientRect();
      if(!key.hidden&&key.offsetWidth){const k=key.getBoundingClientRect();occupied.push({l:k.left-frame.left-6,r:k.right-frame.left+6,t:k.top-frame.top-6,b:k.bottom-frame.top+6})}
      for(const {btn,d,highest} of labels){
        const piping=mode==="packages"&&pm;
        if(d.yard&&!piping){btn.hidden=true;continue}
        // District colors only mean something in Districts and Packages; elsewhere they would read as green or amber.
        btn.style.setProperty("--district",mode==="issues"||mode==="changes"?"#5d7189":hex(d.color));
        point.set(d.x,(piping&&!d.yard?Math.max(.35,highest*.22):highest)+.6,d.z).project(camera);
        const x=(point.x+1)*w/2,y=(1-point.y)*h/2;
        // Measure each label once; a label that would overlap a bigger district's label, run off the screen or sit
        // under a panel is hidden. Districts come biggest first, so the bigger one keeps its name.
        if(!btn._w){btn.hidden=false;btn._w=btn.offsetWidth||120;btn._h=btn.offsetHeight||30}
        // A short vertical nudge preserves the association with the district.
        let offset=null;
        if(!pick||piping&&pick.packages)for(const dy of [0,-btn._h-10,btn._h+10]){
          const box={l:x-btn._w/2-6,r:x+btn._w/2+6,t:y+dy-btn._h-4,b:y+dy+4};
          if(box.t<=112||box.b>=h-Math.max(90,cover.b)||box.l<=8||box.r>=w-8-cover.r)continue;
          if(occupied.some(o=>box.l<o.r&&box.r>o.l&&box.t<o.b&&box.b>o.t))continue;
          occupied.push(box);offset=dy;break;
        }
        btn.hidden=offset===null;
        if(offset!==null){
          btn.style.transform='translate('+Math.round(x)+'px,'+Math.round(y+offset)+'px) translate(-50%,-100%)';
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
      if(tour && !tour.held && t>=flightAt){
        if(tour.i+1<tour.stops.length)showStop(tour.i+1);else stopFlight();
      }
      if(move){
        const u=clamp((t-move.t)/move.ms,0,1),v=u*u*(3-2*u);
        for(const key in move.to)cam[key]=move.from[key]+(move.to[key]-move.from[key])*v;
        if(u===1)move=null;
        dirty=true;
      }
      if(dirty||easing)position();
      world.render(time);
      $(".city-loading")?.remove();
      if(!paused||move||flight||easing)wake();
    }
    function fly(to,ms=660){
      if(reduced){Object.assign(cam,to);dirty=true}
      else move={from:{...cam},to,t:performance.now(),ms};
      wake();
    }
    function paintScene(){
      if(data.setIssues(mode==="changes"&&G.diff?window.keelChange.filtered:undefined)){
        for(const {btn,d} of labels){
          if(d.yard)continue;
          if(d.issues.size)btn.dataset.issues=d.issues.size;
          else delete btn.dataset.issues;
          btn.title=d.label+" · "+number(d.size)+" units · "+plural(d.issues.size,"issue");
          btn.setAttribute("aria-label",btn.title);
        }
      }
      world.paint(mode,pick,trace,prStep?.blocks,mode==="journeys"&&!trace?journeyFocus():null);dirty=true;wake();
      if(hovered)world.hover(hovered!==pick?hovered:null);
      colorKey();
    }
    function paint(){
      paintScene();
      for(const b of dialog.querySelectorAll("[data-mode]"))b.setAttribute("aria-pressed",String(b.dataset.mode===mode));
      dialog.dataset.mode=mode;
      $("footer strong").textContent=number(blocks.length)+" buildings · "+number(G.nodes.length)+" units";
      $("footer small").textContent="";
      prPanel();
      $(".city-guide").textContent=pick?"": "Drag to orbit · Scroll to zoom · Select a tower";
      if(mode==="packages"&&pm&&!trace){
        const leaking=pm.tanks.filter(t=>t.vulnerable).length;
        $("footer strong").textContent=number(pm.local.length)+" packages · "+number(pm.total)+" outside libraries";
        $("footer small").textContent="";
        if(!pick)$(".city-guide").textContent=leaking?leaking+(leaking===1?" library has":" libraries have")+" a known security problem. Click a red pipe or tank."
          :pm.advisories.length||pm.audited.length?"No known security problems in the audit report. Click a pipe or tank.":"Click a pipe or tank to see who uses what.";
      }
      if(trace){
        $("footer strong").textContent=trace.ids.length+" units · Inferred path";
        $("footer small").textContent="Select a step to explore branches";
      } else if(mode==="changes"&&!pick){
        $(".city-guide").textContent=!G.diff?"Choose a pull request to inspect its impact."
          :prStep?(prSteps().byCommit?"Commit ":"Part ")+(prSteps().indexOf(prStep)+1)+" of "+prSteps().length+" · "+plural(prStep.blocks.size,"tower")+" changed"
          :G.diff.base+" → "+G.diff.head+" · "+G.diff.changed.length+" changed · "+G.diff.impacted.length+" affected";
      } else if(mode==="journeys"&&!pick){
        const list=journeyList(),stuck=list.reduce((n,j)=>n+j.stuck.length,0);
        $(".city-guide").textContent=!list.length?"No customer journeys found in this map."
          :jStep?jStep.name+" · "+plural(jStep.keyStops.length,"stop")+" · "+(jStep.stuck.length?plural(jStep.stuck.length,"place")+(list.traffic?" people get stuck":" people may get stuck"):"no stuck points found")
          :plural(list.length,"journey")+" · "+(stuck?plural(stuck,"place")+(list.traffic?" people get stuck":" people may get stuck"):"no stuck points found")+". Pick one to follow it.";
      }
    }
    // Customer journeys: what a customer does, followed through the towers it passes, with the places people get
    // stuck. Journeys come from the watch list in keel.json, or else from the screens: each screen is followed through
    // the code it renders and calls to the server, its code, the data it saves and outside services.
    // Stuck points: real failures or slow responses when traffic is loaded; otherwise requests nothing answers and
    // known problems on the way.
    let journeys=null,jStep=null;
    const DOWN=new Set(["renders","calls","http","handles","reads","writes","depends","external","enqueues"]);
    const STOPS=new Set(["endpoint","missing_endpoint","table","external","job"]);
    const STAGE={page:"Screen",component:"Screen part",hook:"Screen logic",endpoint:"Server address",missing_endpoint:"Missing server address",
      handler:"Server code",service:"Server code",function:"Code",table:"Saved data",external:"Outside service",job:"Background job"};
    const RANK=["missing_endpoint","endpoint","table","external","job","page","handler","service","hook","component","function"];
    const rankOf=n=>{const i=RANK.indexOf(n.kind);return i<0?RANK.length:i};
    function journeyList(){
      if(journeys)return journeys;
      const out=new Map(),up=new Map(),byId=K.byId;
      for(const e of G.edges){
        if(!DOWN.has(e.kind)||e.change==="removed")continue;
        if(!out.has(e.source))out.set(e.source,[]);out.get(e.source).push(e.target);
        if(!up.has(e.target))up.set(e.target,[]);up.get(e.target).push(e.source);
      }
      const traffic=new Map((G.runtime?.routes||[]).map(r=>[r.id,r]));
      const problems=new Map();
      // Only problems that slow customers down or make a step fail count; security issues have their own view.
      for(const f of G.findings||[])if((f.severity==="high"||f.severity==="medium")&&(f.category==="reliability"||f.category==="performance")&&f.scope!=="dev"&&!problems.has(f.node))problems.set(f.node,f);
      function stuck(n){
        const r=traffic.get(n.id);
        if(r?.count&&r.failed/r.count>=.02)return `${Math.max(1,Math.round(100*r.failed/r.count))} in 100 requests fail here`;
        if(r?.count&&r.p95>=1000)return `Slow: some requests take ${(r.p95/1000).toFixed(1)} seconds`;
        if(n.kind==="missing_endpoint")return "Nothing answers this request, so the screen waits or shows an error";
        const f=problems.get(n.id);
        return f?(f.category==="performance"?"May be slow: ":"May fail: ")+f.title.replace(/`/g,""):"";
      }
      function follow(start){
        const parent=new Map([[start,null]]),depth=new Map([[start,0]]),queue=[start],keys=[];
        for(let i=0;i<queue.length&&parent.size<2500;i++){
          const id=queue[i],n=byId.get(id);
          if(!n)continue;
          if(STOPS.has(n.kind)&&id!==start)keys.push(id);
          if(n.kind==="table"||n.kind==="external"||depth.get(id)>=12)continue;
          for(const t of out.get(id)||[]){
            if(parent.has(t)||!byId.has(t)||byId.get(t).kind==="test")continue;
            parent.set(t,id);depth.set(t,depth.get(id)+1);queue.push(t);
          }
        }
        // Keep only the paths that lead somewhere: to the server, saved data or an outside service.
        const keep=new Set([start]);
        for(const k of keys.slice(0,40))for(let x=k;x!=null&&!keep.has(x);x=parent.get(x))keep.add(x);
        return {parent,depth,keep,keys};
      }
      function journey(name,start,lead=[]){
        const f=follow(start);
        lead.forEach((id,i)=>{f.keep.add(id);f.depth.set(id,i-lead.length);f.parent.set(id,i?lead[i-1]:null)});
        if(lead.length)f.parent.set(start,lead.at(-1));
        const towers=new Map(),arcs=new Map();
        for(const id of f.keep){
          const b=owner.get(id),n=byId.get(id);
          if(!b||!n)continue;
          if(!towers.has(b))towers.set(b,{block:b,depth:Infinity,nodes:[]});
          const t=towers.get(b);t.depth=Math.min(t.depth,f.depth.get(id));t.nodes.push(n);
          const a=owner.get(f.parent.get(id));
          if(a&&a!==b&&!arcs.has(a.index+">"+b.index))arcs.set(a.index+">"+b.index,{a,b,http:true});
        }
        const stops=[...towers.values()].sort((x,y)=>x.depth-y.depth).map(t=>{
          const nodes=t.nodes.sort((x,y)=>rankOf(x)-rankOf(y)),main=nodes[0];
          const hit=nodes.map(n=>[n,stuck(n)]).find(([,why])=>why);
          return {block:t.block,main:hit?.[0]||main,stage:STAGE[(hit?.[0]||main).kind]||"Code",why:hit?.[1]||""};
        });
        for(const x of stops)x.key=!!x.why||x.main.kind==="page"||STOPS.has(x.main.kind);
        const stuckTowers=new Set(stops.filter(x=>x.why).map(x=>x.block));
        for(const a of arcs.values())a.bad=stuckTowers.has(a.b);
        return {name,stops,keyStops:stops.filter(x=>x.key),stuck:stops.filter(x=>x.why),arcs:[...arcs.values()],reaches:f.keys.length};
      }
      const watched=(G.config?.watch||[]).filter(w=>w&&w.endpoint);
      const list=[];
      if(watched.length){
        for(const w of watched){
          const ep=G.nodes.find(n=>n.kind==="endpoint"&&[n.id,n.name,n.path,(n.method||"")+" "+(n.path||"")].includes(w.endpoint));
          if(!ep)continue;
          // Lead in from the screen that sends this request, if the map has one.
          const seen=new Map([[ep.id,null]]),queue=[ep.id];let screen=null;
          for(let i=0;i<queue.length&&!screen&&seen.size<3000;i++)for(const s2 of up.get(queue[i])||[]){
            if(seen.has(s2))continue;seen.set(s2,queue[i]);queue.push(s2);
            if(byId.get(s2)?.kind==="page"){screen=s2;break}
          }
          const lead=[];for(let x=screen;x&&x!==ep.id;x=seen.get(x))lead.push(x);
          list.push(journey(w.name||w.endpoint,ep.id,lead));
        }
        list.source="watch";
      }else{
        const seen=new Set();
        for(const n of G.nodes){
          if(n.kind!=="page"||/layout$/i.test(n.route||n.name))continue;
          const name="Opens "+(n.route||n.name);
          if(seen.has(name))continue;
          const j=journey(name,n.id);
          const key=j.stops.map(x=>x.block.index).join(",");
          if(!j.reaches||seen.has(key))continue;
          seen.add(key);seen.add(name);list.push(j);
        }
        list.sort((a,b)=>b.reaches-a.reaches);
        list.splice(8);
        list.source="screens";
      }
      list.sort((a,b)=>b.stuck.length-a.stuck.length);
      list.traffic=traffic.size>0;
      return journeys=list;
    }
    function journeyFocus(){
      const list=journeyList();
      if(jStep)return {towers:new Set(jStep.stops.map(x=>x.block)),stuck:new Set(jStep.stuck.map(x=>x.block)),arcs:jStep.arcs};
      return {towers:new Set(list.flatMap(j=>j.stops.map(x=>x.block))),stuck:new Set(list.flatMap(j=>j.stuck.map(x=>x.block))),arcs:list.flatMap(j=>j.arcs).slice(0,80)};
    }
    function journeyPanel(){
      const panel=$(".city-pr"),list=journeyList();
      panel.hidden=!!pick||!!trace||!!tour||!drawer.hidden;
      if(panel.hidden)return;
      const at=jStep?list.indexOf(jStep):-1,stuck=list.reduce((n,j)=>n+j.stuck.length,0);
      const verb=list.traffic?" people get stuck":" people may get stuck";
      const stuckText=j=>j.stuck.length?plural(j.stuck.length,"place")+verb:"no stuck points found";
      panel.innerHTML=`<h2>Customer journeys</h2>
        <p>${list.source==="watch"?"From the watch list in keel.json.":"Each screen, followed to the server and the data it uses."}
          ${list.traffic?"Red marks where people get stuck: failures and slow steps in real traffic, and likely problems in the code.":"Red marks where people may get stuck, from the code."}</p>
        ${list.length?`<div class="city-pr-nav"><button data-j="${at-1}" ${at<0?"disabled":""} aria-label="Previous">‹</button>
          <span>${at<0?"All journeys":(at+1)+" of "+list.length}</span>
          <button data-j="${at+1}" ${at+1>=list.length?"disabled":""} aria-label="Next">›</button></div>
        <ol><li><button data-j="-1" ${at<0?'aria-current="true"':""}><b>All journeys</b><small>${plural(list.length,"journey")} · ${stuck?plural(stuck,"place")+verb:"no stuck points found"}</small></button></li>
        ${list.map((j,i)=>`<li><button data-j="${i}" ${i===at?'aria-current="true"':""} class="${j.stuck.length?"stuck":""}"><span class="city-pr-n">${i+1}</span><b>${esc(j.name)}</b>
          <small>${plural(j.keyStops.length,"stop")} · ${stuckText(j)}</small></button>
          ${i===at?`<div class="city-pr-towers">${j.keyStops.slice(0,24).map(x=>`<button data-pr-tower="${x.block.index}" class="${x.why?"stuck":""}"><i>${esc(x.stage)}</i> ${esc(x.main.name)}<small>${esc(x.why||x.block.district.label)}</small></button>`).join("")}${j.keyStops.length>24?`<small>and ${j.keyStops.length-24} more stops</small>`:""}</div>`:""}</li>`).join("")}</ol>`
        :`<p>Add a watch list to keel.json to name the journeys that matter, then map again.</p>`}
        ${list.traffic?"":`<details class="city-pr-more"><summary>See real stuck points</summary><p>Map with a traffic sample to mark real failures and slow steps:</p><pre>keel analyze . --telemetry traffic.jsonl</pre></details>`}`;
      if(at>=0)panel.querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
      else panel.scrollTop=0;
    }
    function journeyGo(i){
      const list=journeyList();
      jStep=i>=0&&i<list.length?list[i]:null;
      paint();
      if(!jStep){home();return}
      const towers=jStep.stops.map(x=>x.block),x=towers.reduce((s,b)=>s+b.x,0)/towers.length,z=towers.reduce((s,b)=>s+b.z,0)/towers.length;
      const spread=Math.max(10,...towers.map(b=>Math.hypot(b.x-x,b.z-z)*2+6));
      fly({x,y:1,z,zoom:clamp(span/spread/1.4,1,2),tilt:.68},700);
    }
    // The PR side panel: step through the pull request one commit at a time, like reading it in order.
    // Without commit history in the map, it steps through the changed parts instead.
    let prStep=null,prList=null;
    function prSteps(){
      if(prList||!G.diff)return prList||[];
      const towerOf=new Map();
      for(const b of blocks)for(const n of b.nodes)towerOf.set(n.id,b);
      const towers=ids=>new Set(ids.map(id=>towerOf.get(id)).filter(Boolean));
      const commits=(G.diff.commits||[]).map(c=>({title:c.title,sub:[c.sha,c.author,c.date].filter(Boolean).join(" · "),ids:new Set(c.changed||[]),blocks:towers(c.changed||[])})).filter(x=>x.blocks.size);
      prList=commits.length?commits:districts.map(d=>({title:d.label,sub:"",ids:new Set(G.diff.changed),blocks:new Set(d.blocks.filter(b=>b.changed))})).filter(x=>x.blocks.size).sort((a,b)=>b.blocks.size-a.blocks.size);
      prList.byCommit=commits.length>0;
      return prList;
    }
    function prPanel(){
      if(mode==="journeys")return journeyPanel();
      const panel=$(".city-pr"),steps=prSteps();
      panel.hidden=mode!=="changes"||!!pick||!!trace||!!tour||!drawer.hidden;
      if(panel.hidden)return;
      if(!G.diff){
        panel.innerHTML="<h2>Pull requests</h2>"+window.keelReviews.comparisonPicker();
        return;
      }
      const m=G.diff.merge;
      const label=G.meta.staticDemo&&G.meta.example?"Sample PR · Checkout and billing":m?(m.pr?"#"+m.pr+" · ":"")+(m.title||m.branch||"Merge"):G.diff.base+" → "+(G.diff.head||"working tree");
      const summary=`${G.diff.key?`<a class="reviewBack" href="${window.keelReviews.reviewUrl(null,true)}">← All pull requests</a>`:""}
        <div class="city-pr-title">${esc(label)}</div><keel-pr-issues></keel-pr-issues>`;
      if(!steps.length){panel.innerHTML=summary+"<p>No mapped units changed. Check the selected revisions or compare another branch.</p>";return}
      const at=prStep?steps.indexOf(prStep):-1;
      const changedTowers=blocks.filter(b=>b.changed).length;
      panel.innerHTML=`${summary}<h2>${steps.byCommit?"Commits in this PR":"Changes by part"}</h2>
        <p>${steps.byCommit?"Go through the pull request one commit at a time.":"Go through the changed parts one at a time."}</p>
        <div class="city-pr-nav"><button data-pr-step="${at-1}" ${at<0?"disabled":""} aria-label="Previous">‹</button>
          <span>${at<0?"All changes":(at+1)+" of "+steps.length}</span>
          <button data-pr-step="${at+1}" ${at+1>=steps.length?"disabled":""} aria-label="Next">›</button></div>
        <ol><li><button data-pr-step="-1" ${at<0?'aria-current="true"':""}><b>All changes</b><small>${plural(changedTowers,"tower")} changed · ${plural(blocks.filter(b=>b.impact&&!b.changed).length,"tower")} affected</small></button></li>
        ${steps.map((x,i)=>`<li><button data-pr-step="${i}" ${i===at?'aria-current="true"':""}><span class="city-pr-n">${i+1}</span><b>${esc(x.title)}</b>
          <small>${plural(x.blocks.size,"tower")} changed${x.sub?" · "+esc(x.sub):""}</small></button>
          ${i===at?`<div class="city-pr-towers">${[...x.blocks].slice(0,12).map(b=>{
            // Name the files this step changed in the tower, not the whole tower.
            const files=[...new Set(b.nodes.filter(n=>x.ids.has(n.id)).map(n=>(n.file||"").split("/").pop()).filter(Boolean))];
            return `<button data-pr-tower="${b.index}">${esc(files[0]||title(b))}${files.length>1?` <em>+${files.length-1} more</em>`:""}<small>${esc(b.district.label)}</small>${badge(b.issues)}</button>`}).join("")}${x.blocks.size>12?`<small>and ${x.blocks.size-12} more</small>`:""}</div>`:""}</li>`).join("")}</ol>`;
      if(at>=0)panel.querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
      else panel.scrollTop=0;
    }
    function prGo(i){
      const steps=prSteps();
      prStep=i>=0&&i<steps.length?steps[i]:null;
      paint();
      if(!prStep){home();return}
      const list=[...prStep.blocks],x=list.reduce((s,b)=>s+b.x,0)/list.length,z=list.reduce((s,b)=>s+b.z,0)/list.length;
      const spread=Math.max(8,...list.map(b=>Math.hypot(b.x-x,b.z-z)*2+6));
      const y=list.reduce((s,b)=>s+(b.shown||b.h),0)/list.length*.55;
      fly({x,y,z,zoom:clamp(span/spread/1.6,1,2),tilt:.66},700);
    }
    // What the colors mean, in plain words, for the mode on screen.
    function colorKey(){
      const swatch=(color,text,shape="")=>`<li><i class="${shape}" style="--c:${color}"></i>${esc(text)}</li>`;
      const rows=trace?[]:mode==="changes"?(G.diff?[
          swatch("#68ffae","Changed in this pull request"),
          swatch("#ffbd65","Not changed, but uses changed code. Check it."),
          swatch("#49617a","Not touched")]:[])
        :mode==="issues"?[swatch("#ff626e","Has a problem to fix"),swatch("#4a667e","No problem found")]
        :mode==="journeys"?[swatch("#5fffd7","On the journey"),swatch("#ff5a67",journeyList().traffic?"People get stuck here":"People may get stuck here"),swatch("#62ffdf","Moving light: people on their way","dot"),swatch("#26323f","Not on this journey")]
        :mode==="packages"&&pm?[
          swatch("#7d93ab","Pipe: one part uses another's code","pipe"),
          swatch("#ff8f6b","JavaScript library","tank"),
          swatch("#7cc4ff","Python library","tank"),
          swatch("#8a96a8","Testing tool","tank"),
          ...(pm.tanks.some(t=>t.vulnerable)?[swatch("#ff4f5e","Known security problem (leaking)","tank")]:[])]
        :[swatch("#76baff","Each color is one part of the code"),swatch("#83baff","Taller tower: more code","tall"),swatch("#62ffdf","Moving light: code that calls other code","dot")];
      if((trace||mode!=="packages"&&mode!=="issues"&&mode!=="journeys")&&(trace?.towers||blocks).some(b=>b.issues.length))
        rows.unshift(swatch("#ff455c",trace||mode==="districts"?"Red tower · issue found":mode==="changes"&&G.diff?"Red ring and roof · PR issue":"Red roof · issue found"));
      const key=$(".city-key");
      key.hidden=!rows.length;
      const expanded=key.querySelector("details")?.open;
      key.innerHTML=rows.length?`<strong>What the colors mean</strong><details><summary>Color key</summary><ul>${rows.join("")}</ul></details>`:"";
      const details=key.querySelector("details");
      if(details){
        const narrow=matchMedia("(max-width:720px)").matches;
        details.open=!narrow || !!expanded;
        details.ontoggle=()=>{dirty=true;wake()};
      }
    }
    function resetPick(){clearTrace();pick=null;drawer.hidden=true;paint()}
    function visit(d,ms){
      if(pick||!drawer.hidden)resetPick();
      fly({x:d.x,y:2.4,z:d.z,zoom:Math.min(3.5,span/Math.max(18,16*w/h)),angle:cam.angle+.37,tilt:.57},ms);
      $(".city-guide").textContent=d.label+" · "+number(d.size)+" units · "+plural(d.issues.size,"issue");
    }
    function stopFlight(){
      flight=0;move=null;$("[data-flight]").textContent="Fly through";
      if(tour){tour=null;bot.hidden=true;dialog.classList.remove("touring")}
    }
    // The tour: Keel, a ring-shaped guide, flies through the city and says in plain words what each stop means.
    // Its face follows the news: happy, curious, worried or proud.
    let tour=null;
    const STOP=2000;
    const bot=document.createElement("div");bot.className="city-bot";bot.hidden=true;
    bot.innerHTML=`<div class="city-bot-face" aria-hidden="true"><svg viewBox="0 0 80 80"><circle class="halo" cx="40" cy="40" r="30"/><circle class="ring" cx="40" cy="40" r="25"/>
      <ellipse class="eye" cx="32" cy="37" rx="3.3" ry="4.4"/><ellipse class="eye" cx="48" cy="37" rx="3.3" ry="4.4"/>
      <path class="brow"/><path class="brow"/><path class="mouth"/></svg></div>
      <div class="city-bot-talk" role="status" aria-live="polite"><small></small><strong></strong><p></p>
      <div class="city-bot-row"><span class="city-bot-bar"><i></i></span><button data-tour-end>End tour</button></div></div>`;
    dialog.append(bot);
    const FACES={
      happy:{mouth:"M29 47 Q40 57 51 47",brows:["M27 29 Q32 26 36 29","M44 29 Q48 26 53 29"]},
      curious:{mouth:"M33 50 Q41 53 48 48",brows:["M27 27 Q32 24 36 27","M44 30 L53 30"]},
      worried:{mouth:"M31 53 Q40 45 49 53",brows:["M27 31 L36 27","M44 27 L53 31"]},
      proud:{mouth:"M28 46 Q40 60 52 46 Z",brows:["M27 28 Q32 25 36 28","M44 28 Q48 25 53 28"]},
    };
    function count(d,kind){let n=0;for(const b of d.blocks)for(const x of b.nodes)if(x.kind===kind)n++;return n}
    function tourStops(){
      const list=xs=>xs.length<2?xs.join(""):xs.slice(0,-1).join(", ")+" and "+xs.at(-1);
      const stops=[{mood:"happy",title:"Hi, I'm Keel",mode:"districts",
        say:`This is ${G.meta.name}, drawn as a city. Each tower is a group of files. Taller towers hold more code.`}];
      for(const d of [...districts].filter(d=>d.label!=="Other modules").sort((a,b)=>b.size-a.size).slice(0,3)){
        const screens=count(d,"page"),apis=count(d,"endpoint"),tables=count(d,"table");
        const has=[screens&&plural(screens,"screen"),apis&&plural(apis,"API address","API addresses"),tables&&plural(tables,"database table")].filter(Boolean);
        stops.push({mood:"curious",title:d.label,at:d,mode:"districts",
          say:`${d.label} is one of the biggest parts, with ${plural(d.size,"piece")} of code.${has.length?" It has "+list(has)+".":""}`});
      }
      const doors=districts.map(d=>({d,screens:count(d,"page"),apis:count(d,"endpoint")})).sort((a,b)=>b.screens+b.apis-a.screens-a.apis)[0];
      if(doors&&doors.screens+doors.apis)stops.push({mood:"happy",title:"Where people come in",at:doors.d,mode:"districts",
        say:`People start here, in ${doors.d.label}: ${[doors.screens&&plural(doors.screens,"screen"),doors.apis&&plural(doors.apis,"API address","API addresses")].filter(Boolean).join(" and ")}.`});
      const worst=districts.map(d=>({d,all:d.issues.size,high:[...d.issues].filter(f=>f.severity==="high").length}))
        .sort((a,b)=>b.high-a.high||b.all-a.all)[0];
      if(worst?.all)stops.push({mood:worst.high?"worried":"curious",title:"Problems to fix",at:worst.d,mode:"issues",
        say:`${worst.d.label} has ${plural(worst.all,"problem")}${worst.high?", and "+number(worst.high)+(worst.high===1?" is":" are")+" serious":""}. Red towers show where. Click one to see how to fix it.`});
      else stops.push({mood:"happy",title:"No problems found",mode:"issues",say:"keel found no problems in this code. Nice work."});
      if(G.diff){
        const level=G.diff.impact?.risk?.level;
        const most=[...districts].sort((a,b)=>b.blocks.filter(x=>x.changed).length-a.blocks.filter(x=>x.changed).length)[0];
        stops.push({mood:level==="high"?"worried":level==="medium"?"curious":"happy",title:"This change",at:most,mode:"changes",
          say:`This change edits ${plural(G.diff.changed.length,"piece")} of code and reaches ${plural(G.diff.impacted.length,"more piece")}. Green towers changed. Orange towers use the changed code. Red rings mark its issues.${level?" Risk: "+level+".":""}`});
      }
      if(pm){
        const p=pm.pipes.find(x=>x.from.label!=="Other modules"&&x.to.label!=="Other modules")||pm.pipes[0];
        stops.push({mood:"curious",title:"How the parts connect",mode:"packages",
          say:p?`Pipes show which code uses which. The busiest pipe: ${p.to.label} uses ${p.from.label} in ${plural(p.files,"file")}.`:"Pipes show which code uses which."});
        const leaky=pm.tanks.find(t=>t.vulnerable);
        if(leaky)stops.push({mood:"worried",title:"A leaking pipe",tank:leaky,mode:"packages",
          say:`${leaky.lib.name} has a known security problem. Its red pipes show where it leaks into your code. Click it to see how to fix it.`});
        else if(pm.tanks.length)stops.push({mood:"happy",title:"Outside libraries",tank:pm.tanks[0],mode:"packages",
          say:`These tanks are libraries from outside your code. Taller tanks are used by more files. ${pm.tanks[0].lib.name} is used the most.`});
      }
      const blocked=journeyList().find(j=>j.stuck.length);
      if(blocked){
        const at=blocked.stuck[0];
        stops.push({mood:"worried",title:"Where people get stuck",at:at.block,mode:"journeys",
          say:`People on "${blocked.name}" ${journeyList().traffic?"get":"may get"} stuck at ${at.main.name}. ${at.why}.`});
      }
      stops.push({mood:"proud",title:"That's the tour",mode:G.diff?"changes":"districts",say:"Click any tower to look inside, or press Fly through to watch again."});
      return stops;
    }
    function showStop(i){
      const s=tour.stops[i];tour.i=i;
      clearTrace();pick=null;drawer.hidden=true;
      if(s.mode&&s.mode!==mode){mode=s.mode;fit()}
      paint();
      const turn=cam.angle+.32;
      if(s.at)fly({x:s.at.x,y:2.4,z:s.at.z,zoom:Math.min(3.2,span/Math.max(18,16*w/h)),angle:turn,tilt:.57},900);
      else if(s.tank)fly({x:s.tank.x,y:1,z:s.tank.z,zoom:2.3,angle:turn,tilt:.72},900);
      else fly({x:cx,y:1.8,z:cz,zoom:1,angle:turn,tilt:.66},900);
      const face=FACES[s.mood]||FACES.happy;
      bot.className="city-bot mood-"+s.mood;bot.hidden=false;dialog.classList.add("touring");
      const [b1,b2]=bot.querySelectorAll(".brow");b1.setAttribute("d",face.brows[0]);b2.setAttribute("d",face.brows[1]);
      bot.querySelector(".mouth").setAttribute("d",face.mouth);
      bot.querySelector("small").textContent=(i+1)+" of "+tour.stops.length;
      bot.querySelector("strong").textContent=s.title;
      bot.querySelector("p").textContent=s.say;
      // The tour drives itself: two seconds a stop. Pause holds it.
      flightAt=performance.now()+STOP;
      const bar=bot.querySelector(".city-bot-bar i");
      bar.style.animation="none";void bar.offsetWidth;bar.style.animation="";
      bot.classList.toggle("held",!!tour.held);
      wake();
      wake();
    }
    function startTour(){
      mode="districts";resetPick();
      tour={stops:tourStops(),i:0,held:false};flight=1;prStep=null;jStep=null;
      $("[data-flight]").textContent="Stop tour";
      showStop(0);
    }
    bot.querySelector("[data-tour-end]").onclick=()=>stopFlight();
    function home(){
      stopFlight();resetPick();
      // Closing a tower while stepping through the PR goes back to that commit, not the whole city.
      if(prStep&&mode==="changes"){prGo(prSteps().indexOf(prStep));return}
      if(jStep&&mode==="journeys"){journeyGo(journeys.indexOf(jStep));return}
      // Packages mode looks further down, into the streets where the pipes run.
      fly({angle:.54+Math.round((cam.angle-.54)/(2*Math.PI))*2*Math.PI,tilt:mode==="packages"?.98:.66,x:cx,y:mode==="packages"?-.6:1.8,z:cz,zoom:1});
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
          district:original.district,label:K.byId.get(id).name,issues:byUnit.get(id)||[]};
      });
      const links=path.edges.map((e,i)=>({a:towers[i],b:towers[i+1],http:e.kind==="http"}));
      trace={...path,towers,links,origin};
      dialog.classList.add("tracing");
      markers.replaceChildren();
      for(const [i,tower] of towers.entries()){
        const btn=document.createElement("button");
        btn.innerHTML=`<b>${i+1}</b><span>${esc(tower.label)}</span>`;
        if(tower.issues.length){
          btn.className="has-issue";
          btn.setAttribute("aria-label",tower.label+" · "+plural(tower.issues.length,"issue"));
        }
        btn.title=btn.getAttribute("aria-label")||tower.label;btn.onclick=()=>selectStep(i);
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
        row.innerHTML=`<small>${i+1} · ${i?esc(path.edges[i-1].kind):"Start"}</small>${esc(n.name)}${badge(towers[i].issues)}`;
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
      const finding=pick.issues[0];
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

    function badge(issues){
      return issues?.length?`<span class="city-issue">! ${plural(issues.length,"issue")} · ${esc(issues[0].severity)}</span>`:"";
    }
    function reviewIssue(f){
      if(f.resource){dialog.close();window.keelArchitecture?.(f.resource);return}
      if(!f.id){if(K.byId.has(f.node))isolate(K.byId.get(f.node));return}
      dialog.close();K.showIssue(f.finding||f);
    }
    function guide(el,f){
      const aside=document.createElement("section");
      aside.className="city-help";
      aside.innerHTML=`<strong><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 3v6M3 16H1m30 0h-2" stroke="currentColor" stroke-width="2"/><circle cx="16" cy="3" r="2" fill="currentColor"/><rect x="3" y="8" width="26" height="20" rx="8" fill="currentColor"/><rect x="7" y="12" width="18" height="11" rx="5" fill="#092631"/><path d="M12 16v3m8-3v3" stroke="currentColor" stroke-width="2"/></svg>Keel guide · ${esc(f.severity)}</strong>
        <p>${esc(f.title)}</p><details><summary>How to fix</summary>${esc(f.fix||f.plain||"Open the issue to inspect the code.")}</details>
        <button>Review issue</button>`;
      const button=aside.querySelector("button");
      if(!f.id)button.textContent="Show path";
      button.onclick=()=>reviewIssue(f);
      el.append(aside);
    }
    function primary(b){
      const found=b.issues[0];
      if(found){
        const flagged=b.nodes.find(n=>byUnit.get(n.id)?.includes(found));
        if(flagged)return flagged;
      }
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
        <p>${plural(b.nodes.length,"unit")} · ${plural(b.issues.length,"issue")}${mode==="changes"&&G.diff?" in this PR selection":""}</p>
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
      if(b.issues.length)guide(list,byUnit.get(start.id)?.[0]||b.issues[0]);
      const show=n=>{dialog.close();K.select(n.id,{fly:true})};
      if(chosen)row("Open "+chosen.name,chosen.file||chosen.kind,()=>show(chosen));
      if(b.issues.length){
        section("Issues");
        for(const f of b.issues)row(f.title,f.severity+" · "+f.category,()=>reviewIssue(f)).className="has-issue";
      }
      section("Units");
      const nodes=[...b.nodes].sort((a,b)=>Number(matches(b,query))-Number(matches(a,query))||Number(byUnit.has(b.id))-Number(byUnit.has(a.id)));
      let offset=0;
      function more(){
        for(const n of nodes.slice(offset,offset+24)){
          const wrap=document.createElement("div");wrap.className="city-unit";
          const item=row(n.name,n.kind+" · "+(n.file||n.name),()=>show(n));
          item.insertAdjacentHTML("beforeend",badge(byUnit.get(n.id)));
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
          row((r.a===b?"To ":"From ")+title(other),r.count+" links · Trace one path",()=>isolate(K.byId.get(r.edge.source),r.edge)).insertAdjacentHTML("beforeend",badge(other.issues));
        }
      }
      drawer.scrollTop=0;
      const shift=w>700?5:0;
      fly({tilt:Math.max(.86,cam.tilt),x:b.x+shift*Math.cos(cam.angle),z:b.z-shift*Math.sin(cam.angle),y:b.h*.5-(w<=700?2:0),zoom:clamp(span/Math.max(22,(b.h+10)*w/h),1,7)});
    }
    const matches=(n,q)=>q&&(n.name+" "+(n.file||"")).toLowerCase().includes(q);
    // Packages mode panels. Words stay plain: who uses what, what is wrong, what to do.
    function sheet(kicker,heading,lead){
      clearTrace();stopFlight();drawer.hidden=false;
      drawer.innerHTML=`<button data-back aria-label="Back to skyline">×</button><small>${esc(kicker)}</small><h2>${esc(heading)}</h2><p>${esc(lead)}</p><div class="city-list"></div>`;
      $("[data-back]").onclick=home;
      const list=$(".city-list");
      const section=text=>{const h=document.createElement("h3");h.textContent=text;list.append(h)};
      const row=(text,sub,action)=>{
        const b=document.createElement("button");b.textContent=text;
        const l=document.createElement("small");l.textContent=sub;b.append(l);
        if(action)b.onclick=action;else b.disabled=true;
        list.append(b);return b;
      };
      const note=html=>{const d=document.createElement("div");d.className="city-note";d.innerHTML=html;list.append(d);return d};
      drawer.scrollTop=0;
      return {section,row,note};
    }
    const attr=s=>esc(s).replaceAll('"',"&quot;");
    const SEVERITY={critical:"Critical",high:"High",medium:"Medium",low:"Low",unknown:"Unrated"};
    const focusOn=(x,z)=>fly({x,z,y:1,zoom:clamp(Math.max(cam.zoom,1.5),1.5,2.4),tilt:Math.max(.72,cam.tilt)});
    function packageDrawer(d){
      pick=d;paint();
      const here=d.packages||[];
      const uses=pm.pipes.filter(p=>p.to===d),usedBy=pm.pipes.filter(p=>p.from===d);
      const libs=pm.tanks.filter(t=>t.users.some(([u])=>u===d));
      const {section,row,note}=sheet("District",d.label,here.length?plural(here.length,"package")+" live here.":"No package file of its own.");
      const leaking=libs.filter(t=>t.vulnerable);
      if(leaking.length){
        note(`<strong>Uses ${plural(leaking.length,"library","libraries")} with a known security problem</strong><small>Select one to see what to do.</small>`);
        for(const t of leaking)row(t.lib.name,SEVERITY[t.lib.severity]||"Known problem",()=>tankDrawer(t));
      }
      if(uses.length){section("Uses code from");for(const p of uses)row(p.from.label,plural(p.files,"file")+" here use it",()=>pipeDrawer(p))}
      if(usedBy.length){section("Its code is used by");for(const p of usedBy)row(p.to.label,plural(p.files,"file")+" there use it",()=>pipeDrawer(p))}
      if(libs.length){
        section("Outside libraries it uses");
        for(const t of libs.slice(0,10))row(t.lib.name,(t.vulnerable?"Known security problem · ":"")+plural(t.users.find(([u])=>u===d)[1],"file"),()=>tankDrawer(t));
      }
      if(here.length){section("Packages here");for(const p of here.slice(0,12))row(p.name,plural(p.units,"part")+" of code")}
      if(d.inner)note(`<small>${plural(d.inner,"file")} also use other packages inside this district.</small>`);
      focusOn(d.x,d.z);
    }
    function pipeDrawer(p){
      pick=p.to;paint();
      const {section,row}=sheet("Package link",p.to.label+" uses "+p.from.label,
        plural(p.files,"file")+" in "+p.to.label+" use code from "+p.from.label+". A change in "+p.from.label+" can affect them.");
      section("Which packages");
      for(const x of p.pairs.slice(0,12))row(x.to+" uses "+x.from,plural(x.files,"file"));
      section("Go to");
      row(p.from.label,"Where the code comes from",()=>packageDrawer(p.from));
      row(p.to.label,"Where it is used",()=>packageDrawer(p.to));
      focusOn((p.from.x+p.to.x)/2,(p.from.z+p.to.z)/2);
    }
    function leak(a,lib,users){
      const fixed=a.fixed?.[0];
      const cmd=fixed?(lib.ecosystem==="pypi"?`pip install "${lib.name}>=${fixed}"`:`npm install ${lib.name}@${fixed}`):"";
      const top=users[0],link=/^https?:\/\//.test(a.url||"")?a.url:null;
      return `<div class="city-leak"><strong>${SEVERITY[a.severity]||"Known"} security problem</strong><small>${esc(a.id||"")}</small>
        ${a.summary?`<p>${esc(a.summary)}</p>`:""}
        <h4>What it affects</h4><p>${plural(lib.files,"file")} in ${plural(users.length,"package")} use this library${top?", most of them in "+esc(top[0]):""}. Any of them could run the unsafe code.${a.version?" Version in use: "+esc(a.version)+".":""}</p>
        <h4>How to fix</h4><p>${fixed?"Upgrade "+esc(lib.name)+" to "+esc(fixed)+" or later, then run your tests.":"No fixed version is listed yet. Read the advisory for a workaround, or replace the library."}</p>
        ${cmd?`<code>${esc(cmd)}</code>`:""}${link?`<a href="${attr(link)}" target="_blank" rel="noopener">Read the advisory</a>`:""}</div>`;
    }
    function tankDrawer(t){
      pick=null;paint();
      const lib=t.lib,users=Object.entries(lib.usedBy||{});
      const found=pm.advisories.filter(a=>a.ecosystem===lib.ecosystem&&String(a.library).toLowerCase()===lib.name.toLowerCase());
      const {section,row,note}=sheet("Outside library · "+(lib.ecosystem==="pypi"?"Python":"JavaScript"),lib.name,
        plural(lib.files,"file")+" in "+plural(users.length,"package")+" use it."+(lib.role==="test"?" It is a testing tool.":""));
      for(const a of found)note(leak(a,lib,users));
      if(lib.versions?.length>1)note(`<strong>${lib.versions.length} versions asked for</strong><small>Your packages ask for ${esc(lib.versions.join(", "))}. One shared version avoids surprises.</small>`);
      section("Who uses it");
      for(const [name,files] of users.slice(0,15)){
        const d=pm.byName.get(name)?.district;
        row(name,plural(files,"file")+(d?" · "+d.label:""),d?()=>packageDrawer(d):null);
      }
      focusOn(t.x,t.z);
    }
    function yardDrawer(){
      if(mode!=="packages"){mode="packages";fit()}
      pick=null;paint();
      const {section,row,note}=sheet("Outside libraries","Libraries your code uses",
        "Your code uses "+plural(pm.total,"outside library","outside libraries")+". The tanks show the most used ones and any with a known security problem. Taller means more files use it.");
      const tankOf=name=>pm.tanks.find(t=>t.lib.name===name);
      if(pm.advisories.length){
        section("Known security problems");
        for(const a of pm.advisories.slice(0,20)){
          const t=tankOf(a.library);
          row(a.library,(SEVERITY[a.severity]||"Known")+" · "+(a.summary||a.id)+(a.direct?"":" · comes in through another library"),t?()=>tankDrawer(t):null);
        }
      }else if(!pm.audited.length){
        note(`<strong>Check for security problems</strong><small>Run an audit tool, then give keel its report. Any library with a known problem shows up as a leaking red pipe.</small>
          <code>osv-scanner --format json -r . &gt; audit.json</code><code>keel analyze . --audit audit.json</code>`);
      }else note(`<strong>No known security problems</strong><small>The audit report lists none for these libraries.</small>`);
      section("Most used");
      for(const lib of pm.libraries.slice(0,30)){
        const t=tankOf(lib.name);
        row(lib.name,plural(lib.files,"file")+(lib.advisories?.length?" · known security problem":""),t?()=>tankDrawer(t):null);
      }
      if(pm.unused)note(`<small>${plural(pm.unused,"more library","more libraries")} are listed in package files but never imported in code. These are often build tools or type packages.</small>`);
      focusOn(pm.yard.x,pm.yard.z);
    }
    const results=$(".city-search div");
    search.oninput=()=>{
      const q=search.value.trim().toLowerCase();results.replaceChildren();results.hidden=!q;
      if(!q)return;
      for(const n of G.nodes){
        if(!matches(n,q))continue;
        const b=document.createElement("button");b.textContent=n.name;b.title=n.file||n.name;
        const sub=document.createElement("small");sub.textContent=n.file||n.kind;b.append(sub);
        b.insertAdjacentHTML("beforeend",badge(byUnit.get(n.id)));
        b.onclick=()=>{results.hidden=true;search.value="";inspect(owner.get(n.id),q,n)};
        results.append(b);
        if(results.childElementCount>=8)break;
      }
      if(!results.childElementCount)results.textContent="No matching file or function. Try part of a name.";
    };
    dialog.addEventListener("pointerdown",e=>{if(!e.target.closest(".city-search"))results.hidden=true});
    dialog.addEventListener("keydown",e=>{
      e.stopPropagation();
      if(e.key==="Escape"&&dialog.classList.contains("presenting")){e.preventDefault();present(false);return}
      if(e.key==="Escape"&&!menu.hidden){e.preventDefault();menuOpen(false);tools.focus();return}
      if(e.key==="Enter"&&e.target===search&&!results.hidden)results.firstElementChild?.click();
      if(e.key==="Escape"&&(!results.hidden||pick||flight||!drawer.hidden)){
        e.preventDefault();if(!results.hidden)results.hidden=true;else home();
      }
    });
    dialog.addEventListener("keel:issue-filter",paintScene);
    const panel=$(".city-pr");
    // These controls operate on the current frame, including a paused scene.
    const invalidate=()=>{dirty=true;wake()};
    const glyphs={
      plus:"M5 12h14M12 5v14",minus:"M5 12h14",
      present:"M3 4h18v13H3zM12 17v4M8 21h8",
      snapshot:"M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
    };
    for(const [key,path] of Object.entries(glyphs)){
      const button=$("[data-"+key+"]");
      button.title=button.getAttribute("aria-label")||button.textContent;
      if(button.hasAttribute("aria-label"))button.textContent="";
      button.insertAdjacentHTML("afterbegin",`<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="${path}"/></svg>`);
    }
    const tools=$(".city-tools"),menu=$(".city-menu");
    function menuOpen(on){
      menu.hidden=!on;
      tools.setAttribute("aria-expanded",String(on));
      if(on)menu.querySelector("button").focus();
    }
    tools.onclick=()=>menuOpen(menu.hidden);
    dialog.addEventListener("pointerdown",e=>{
      if(!e.target.closest(".city-tools,.city-menu"))menuOpen(false);
    });
    function present(on){
      menuOpen(false);
      dialog.classList.toggle("presenting",on);
      (on?$("[data-return-ui]"):tools).focus();
      invalidate();
    }
    $("[data-present]").onclick=()=>present(true);
    $("[data-return-ui]").onclick=()=>present(false);
    $("[data-snapshot]").onclick=()=>{
      menuOpen(false);
      tools.focus();
      // Read WebGL immediately after drawing, without preserving every frame's buffer.
      world.render(time);
      const image=document.createElement("canvas");
      image.width=canvas.width;image.height=canvas.height;
      const ctx=image.getContext("2d"),scale=image.width/w;
      ctx.scale(scale,scale);
      ctx.fillStyle="#0c1729";ctx.fillRect(0,0,w,h);
      ctx.drawImage(canvas,0,0,w,h);
      const origin=canvas.getBoundingClientRect();
      for(const {btn,d} of labels){
        if(btn.hidden)continue;
        const rect=btn.getBoundingClientRect(),x=rect.left-origin.left,y=rect.top-origin.top;
        ctx.fillStyle="#102139";ctx.fillRect(x,y,rect.width,rect.height);
        ctx.fillStyle="#f2f7ff";ctx.font="600 14px system-ui";
        ctx.fillText(btn.textContent+(d.issues?.size?" · "+d.issues.size:""),x+6,y+rect.height/2+5,rect.width-12);
      }
      ctx.fillStyle="#79f8d6";ctx.font="bold 17px system-ui";
      ctx.fillText("Keel Skyline · "+$('[aria-pressed=true][data-mode]').textContent,16,30,w-32);
      ctx.fillStyle="#e6ecf4";ctx.font="14px system-ui";
      ctx.fillText($(".city-guide").textContent,16,h-18,w-32);
      image.toBlob(blob=>{
        if(!blob)return;
        const a=document.createElement("a");
        a.href=URL.createObjectURL(blob);a.download="keel-"+mode+".png";
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      });
    };
    const expand=$("[data-sheet]");
    expand.onclick=()=>{
      const enlarged=dialog.classList.toggle("sheet-large");
      expand.textContent=enlarged?"Collapse":"Expand";
      expand.setAttribute("aria-expanded",String(enlarged));
      invalidate();
    };
    const panelSize=new ResizeObserver(invalidate);
    panelSize.observe(panel);panelSize.observe(drawer);panelSize.observe($(".city-key"));
    panel.addEventListener("click",window.keelReviews.pickerClick);
    panel.addEventListener("change",window.keelReviews.pickerChange);
    dialog.addEventListener("keel:reviews",()=>{if(mode==="changes"&&!G.diff)prPanel()});
    panel.onclick=e=>{
      const target=e.target.closest("[data-locate-issue]")?.dataset.locateIssue;
      if(target&&owner.has(target))return inspect(owner.get(target),"",K.byId.get(target));
      const tower=e.target.closest("[data-pr-tower]");
      if(tower){inspect(blocks.find(b=>b.index===Number(tower.dataset.prTower)));return}
      const j=e.target.closest("[data-j]");
      if(j&&!j.disabled){journeyGo(Number(j.dataset.j));return}
      const step=e.target.closest("[data-pr-step]");
      if(step&&!step.disabled)prGo(Number(step.dataset.prStep));
    };
    for(const btn of dialog.querySelectorAll("[data-mode]"))btn.onclick=()=>{
      mode=btn.dataset.mode;prStep=null;jStep=null;if(w)fit();home();
    };
    $("[data-home]").onclick=()=>trace?pathCamera():home();
    $("[data-plus]").onclick=()=>zoom(1.35);
    $("[data-minus]").onclick=()=>zoom(1/1.35);
    $("[data-flight]").onclick=()=>{
      if(flight){stopFlight();return}
      startTour();
    };
    const pause=$("[data-pause]");
    pause.textContent=paused?"Play":"Pause";
    pause.onclick=()=>{
      paused=!paused;
      // During the tour, Pause holds the current stop; Play moves on two seconds later.
      if(tour){tour.held=paused;flightAt=performance.now()+STOP;bot.classList.toggle("held",paused)}
      else if(paused)stopFlight();
      pause.textContent=paused?"Play":"Pause";wake();
    };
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
    // Packages mode: a tank or a pipe under the pointer, before any building.
    function plumbAt(e){
      if(mode!=="packages"||!pm||trace)return null;
      hitAt(e);
      const targets=[world.tanks,...world.plumbing.children.filter(o=>o.userData.pipe)];
      for(const hit of ray.intersectObjects(targets,false)){
        if(hit.object===world.tanks&&pm.tanks[hit.instanceId])return {tank:pm.tanks[hit.instanceId]};
        if(hit.object.userData.pipe)return hit.object.userData;
      }
      return null;
    }
    function plumbTip(p,e){
      canvas.style.cursor="pointer";
      if(hovered){hovered=null;world.hover(null);dirty=true;wake()}
      const t=p.tank,l=p.link;
      const head=t?t.lib.name:l.to.label+" uses "+l.from.label;
      const sub=t?(t.vulnerable?"Known security problem · ":"")+number(p.files||t.lib.files)+" files use it"+(p.district?" in "+p.district.label:"")
        :number(l.files)+" files";
      tip.innerHTML="<strong>"+esc(head)+"</strong><small>"+esc(sub)+"</small>";tip.hidden=false;
      const x=Math.min(e.clientX+14,innerWidth-tip.offsetWidth-8),y=Math.min(e.clientY+16,innerHeight-tip.offsetHeight-8);
      tip.style.transform="translate("+Math.round(x)+"px,"+Math.round(y)+"px)";
    }
    function setHover(b,e){
      canvas.style.cursor=b?"pointer":"";
      if(b!==hovered){hovered=b;world.hover(b&&b!==pick?b:null);dirty=true;wake()}
      tip.hidden=!b;
      if(!b)return;
      const units=(trace?"Step "+(b.index+1):number(b.nodes.length)+" units")+(b.issues.length?" · "+plural(b.issues.length,"issue"):"");
      tip.innerHTML="<strong>"+esc(trace?b.label:title(b))+"</strong><small>"+esc(units)+"</small>";
      const x=Math.min(e.clientX+14,innerWidth-tip.offsetWidth-8),y=Math.min(e.clientY+16,innerHeight-tip.offsetHeight-8);
      tip.style.transform="translate("+Math.round(x)+"px,"+Math.round(y)+"px)";
    }
    function hoverTest(){
      const e=hoverEvent;hoverEvent=null;
      if(!e||drag||!w)return;
      const plumb=plumbAt(e);
      if(plumb){plumbTip(plumb,e);return}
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
      const plumb=plumbAt(e);
      if(plumb){plumb.tank?tankDrawer(plumb.tank):pipeDrawer(plumb.link);return}
      if(mode==="packages"&&pm&&!trace){
        const hit=hitAt(e);
        if(hit)packageDrawer(blocks[hit.instanceId].district);else if(pick)home();
        return;
      }
      const hit=hitAt(e);
      if(hit){
        if(trace)selectStep(hit.instanceId);
        else isolate(primary(blocks[hit.instanceId]));
      }else if(pick)home();
    };
    function fit(){
      center();
      const ps=plots();
      let reach=0;
      for(const d of ps)for(const sx of [-6,6])for(const sz of [-6,6])
        reach=Math.max(reach,Math.abs((d.x+sx-cx)*Math.cos(.54)-(d.z+sz-cz)*Math.sin(.54)));
      span=w<h?clamp(reach*2.12,24,52):Math.min(Math.max(52,39*w/h)*(ps.length===1?.47:1),Math.max(24,reach*2.6));
    }
    const resize=new ResizeObserver(()=>{
      w=canvas.clientWidth;h=canvas.clientHeight;
      if(!w||!h)return;
      // Phones name a district by its last folder and keep the search box short.
      const narrow=w<=520;
      for(const {btn,d} of labels){btn.textContent=narrow?d.label.split("/").filter(Boolean).pop()||d.label:d.label;btn._w=0}
      search.placeholder=narrow?"Search":"Find a file or function…";
      const scale=Math.min(devicePixelRatio,1.6,Math.sqrt(2400000/(w*h)));
      renderer.setPixelRatio(scale);renderer.setSize(w,h,false);
      // Fit the city's width: the widest district corner at the home angle, with a margin.
      // Wide screens keep more margin for tall towers and the header and never zoom out past the old frame.
      fit();
      if(trace)pathCamera();
      dirty=true;wake();
    });
    resize.observe(canvas);
    const narrowKey=matchMedia("(max-width:720px)");
    const sizeKey=()=>{
      const details=$(".city-key details");
      if(details)details.open=!narrowKey.matches;
    };
    narrowKey.addEventListener("change",sizeKey);
    dialog.onclose=()=>{
      narrowKey.removeEventListener("change",sizeKey);
      panelSize.disconnect();resize.disconnect();cancelAnimationFrame(frame);document.removeEventListener("visibilitychange",wake);
      scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose();if(o.isInstancedMesh)o.dispose()});
      renderer.dispose();renderer.forceContextLoss();finish();
    };
    document.addEventListener("visibilitychange",wake);
    if(G.diff||K.state.tab==="impact")mode="changes";
    // A page that reloaded itself (the branch moved) comes back to the same Skyline view.
    if(dialog.querySelector(`[data-mode="${opts.mode}"]`))mode=opts.mode;
    paint();
    // An opt-in, self-paced introduction on the public checkout example only.
    function guideReview(){
      const review=panel.querySelector("keel-pr-issues");
      if(!review?.querySelector("[data-new]"))return;
      const card=document.createElement("section");
      card.className="city-lesson";
      panel.prepend(card);
      const steps=[
        ["Follow the change","Green buildings changed. Amber buildings depend on them. Compare the whole repository below.","Compare"],
        ["Check the baseline","The repository gained one unit. Rule counts stayed flat, but a contract check found a new risk.","Find the risk"],
        ["Review the new finding","New only hides the existing security finding. A migration drops an order column. Expand the evidence below to see what could be lost.","See the fix"],
        ["Plan a safe migration","Read the suggested fix below. Copy the prompt for this one issue or choose All to review both.","Finish"]
      ];
      function show(i){
        const [heading,body,action]=steps[i];
        card.dataset.stage=String(i);
        card.innerHTML=`<small>GUIDED REVIEW · ${i+1} / ${steps.length}</small><strong>${heading}</strong>
          <p>${body}</p><div><button data-advance>${action}</button><button data-skip>Skip guide</button></div>`;
        review.querySelector("[data-all]").click();
        if(i>=2)review.querySelector("[data-new]").click();
        const toggle=review.querySelector("[data-expand]");
        if((toggle.getAttribute("aria-expanded")==="true")!==(i>=2))toggle.click();
        review.querySelector(".pr-compare").open=i===1;
        if(i===3)review.querySelector(".pr-row details")?.setAttribute("open","");
        if(narrowKey.matches&&!dialog.classList.contains("sheet-large"))expand.click();
        const finishGuide=()=>{card.remove();panel.scrollTop=0;toggle.focus({preventScroll:true})};
        card.querySelector("[data-skip]").onclick=finishGuide;
        const next=card.querySelector("[data-advance]");
        next.onclick=()=>i+1===steps.length?finishGuide():show(i+1);
        next.focus({preventScroll:true});panel.scrollTop=0;
      }
      show(0);
    }
    if(G.meta.staticDemo&&G.meta.example&&mode==="changes"&&link.searchParams.get("guide")==="pr")guideReview();
    if(mode==="districts"&&!localStorage.getItem("keel.city.lights")){
      localStorage.setItem("keel.city.lights","1");
      $(".city-guide").textContent="Moving lights sample links found in the code. They are not live traffic.";
    }
  }
  window.keelCity={open};
  // ?view=city opens Skyline; &mode=journeys (or issues, changes, packages) opens it on that mode.
  const query=new URLSearchParams(location.search);
  if(query.get("view")==="city")open({mode:query.get("mode")||undefined});
})();
