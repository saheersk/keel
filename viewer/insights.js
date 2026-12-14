// Evidence is always rendered as text, including user-supplied identifiers.
(()=>{
  const g=window.KEEL, a=g.architecture;
  if(!a)return;
  const make=(tag,text,cls)=>{
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    return el;
  };
  const button=(name,click)=>{
    const b=make('button',name);b.onclick=click;return b;
  };
  const resources=new Map(a.resources.map(n=>[n.id,n]));
  const units=new Map(g.nodes.map(n=>[n.id,n]));
  const sections=new Map();
  let active='Topology';
  function render(root,go,open){
    const box=make('div',null,'archBoard intelligence');
    const tabs=make('div',null,'insTabs'),main=make('div',null,'insMain');
    const title=make('h1'),desc=make('p');
    box.append(make('small','KEEL / INSIGHTS','archEyebrow'),title,desc,tabs,main);
    root.replaceChildren(box);
    function card(heading,subtitle){
      const c=make('section',null,'insCard');
      c.append(make('h3',heading));
      if(subtitle)c.append(make('p',subtitle));
      main.append(c);
      return c;
    }
    function row(c,left,right='',click,flag=false){
      const r=click?button('',click):make('div');
      r.className='insRow'+(flag?' attention':'');
      r.append(make('span',left),make('strong',right));c.append(r);return r;
    }
    function draw(key){
      active=key;
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===key));
      const [name,note,drawSection]=sections.get(key);
      title.textContent=name;desc.textContent=note;main.replaceChildren();
      drawSection({card,row,go,open});root.scrollTop=0;
    }
    for(const key of sections.keys())tabs.append(button(key,()=>draw(key)));
    draw(active);
  }
  window.keelInsights=render;
  sections.set('Topology',['Architecture evidence','Review connections, follow message paths and compare rendered deployments.',({card,row,go})=>{
    const weak=a.links.filter(e=>e.confidence<=65);
    const scores=card('Connection evidence','Scores rank the source of evidence. They are not statistical probabilities.');
    for(const [score,label] of [[100,'Confirmed or observed'],[90,'Direct declaration'],[65,'Inferred relationship'],[35,'Naming or unresolved']]){
      row(scores,label, a.links.filter(e=>e.confidence===score).length+' links · '+score+'/100');
    }
    if(weak.length){
      const d=make('details');d.append(make('summary','Review weaker links'));scores.append(d);
      for(const e of weak.slice(0,100))row(d,resources.get(e.source).name+' → '+resources.get(e.target).name,e.evidence,()=>go(resources.get(e.source)));
    }
    const locks=card('Transactions & waits','Opposite acquisition orders and wait cycles deserve review. Neither proves a deadlock.');
    const waits=a.links.filter(e=>e.kind==='Blocked by');
    for(const e of waits)row(locks,'Session '+resources.get(e.source).name+' waits for '+resources.get(e.target).name,(e.cycle?'Cycle · ':'')+e.detail,()=>go(resources.get(e.source)),e.cycle);
    (a.transactions||[]).forEach((t,i)=>{
      const d=make('details');d.append(make('summary','#'+(i+1)+' · '+t.file+' · '+t.outcome));
      if(t.opposite)row(d,'Reverse lock order','Compare with #'+t.opposite,null,true);
      for(const s of t.steps)row(d,s.action,s.table);
      locks.append(d);
    });
    if(!waits.length&&!a.transactions?.length)locks.append(make('p','Supply --lock-snapshot or map SQL files with explicit BEGIN blocks.'));
    const paths=card('Message delivery','Select a stage to see its source. Paths stop at a consumer, a cycle or 16 resources.');
    for(const path of a.eventPaths||[]){
      const d=make('details');
      d.append(make('summary',resources.get(path.ids[0]).name+' → '+resources.get(path.ids.at(-1)).name+(path.cycle?' · loop':'')));
      path.ids.forEach((id,i)=>row(d,path.steps[i-1]||'Source',resources.get(id).name,()=>go(resources.get(id))));
      paths.append(d);
    }
    if(!a.eventPaths?.length)paths.append(make('p','No supported queue, topic or CDC relationships found.'));
    const env=card('Deployment comparison','Review chart defaults, overlays and optional exported cluster snapshots.');
    if(!a.environments)env.append(make('code','--helm-chart ./chart --overlay prod=prod.yaml --deployed prod=export.yaml'));
    for(const e of a.environments||[]){
      const d=make('details');
      d.append(make('summary',e.name+' · '+e.resources.length+' resources · '+(e.drift?e.drift.length+' differences in export':'No export')));
      for(const x of e.differences)row(d,x.resource,'Defaults → '+e.name+' · '+x.change);
      for(const x of e.drift||[])row(d,x.resource,'Export · '+x.change,null,true);
      for(const [from,to] of e.edges)row(d,from,'→ '+to);
      env.append(d);
    }
  }]);
  window.keelInsightParts={sections,make,button,g,a,units,resources};
})();
