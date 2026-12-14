// A local topology explorer. Each diagram shows one hop so it remains usable on large systems.
(() => {
  const data=window.KEEL.architecture;
  if(!data)return;
  const {resources,links,warnings}=data;
  const findings=data.findings||[],corrections=data.corrections||{};
  const changes=data.changes,checks=changes?.checks||[];
  const changed=new Map((changes?.resources||[]).filter(r=>r.change!=='removed').map(r=>[r.id,r]));
  const noted=new Map(),flagged=new Map();
  for(const f of findings){if(!noted.has(f.resource))noted.set(f.resource,[]);noted.get(f.resource).push(f)}
  for(const c of checks)if(c.resource){if(!flagged.has(c.resource))flagged.set(c.resource,[]);flagged.get(c.resource).push(c)}
  const VERIFY=/Inferred|Unresolved|Shared channel|Naming convention/;
  const byId=new Map(resources.map(n=>[n.id,n]));
  const adjacent=new Map(resources.map(n=>[n.id,[]]));
  for(const e of links){
    adjacent.get(e.source).push(e);
    if(e.target!==e.source)adjacent.get(e.target).push(e);
  }
  const groups={
    Organization:/^Repository$/, Schema:/^Table$/, Messaging:/^(Kafka|Rabbit|Debezium)/,
    Contracts:/^(OpenAPI|gRPC|GraphQL|tRPC)/, Infrastructure:/^(Compose|Docker|Terraform|K8s|Ansible)/,
    Locks:/^Session$/, Code:/^(Code|Source)$/
  };
  const category=n=>Object.keys(groups).find(key=>groups[key].test(n.kind));
  const lists={};
  for(const key in groups)lists[key]=resources.filter(n=>category(n)===key||
    (key==='Locks'&&adjacent.get(n.id).some(e=>e.kind==='Lock request')))
    .sort((a,b)=>adjacent.get(b.id).length-adjacent.get(a.id).length||a.name.localeCompare(b.name));
  const make=(tag,text,cls)=>{
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    return el;
  };
  const button=(label,fn,cls)=>{const b=make('button',label,cls);b.onclick=fn;return b};
  const paths={
    Organization:'M3 5h7l2 2h9v12H3z M3 10h18',
    Schema:'M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0',
    Messaging:'M3 5h18v12H9l-5 4v-4H3z M7 10h10M7 13h6',
    Contracts:'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5',
    Infrastructure:'M3 4h18v6H3zM3 14h18v6H3zM6 7h2M6 17h2',
    Locks:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
    Code:'M8 6l-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
    table:'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
    back:'M20 12H4m7-7-7 7 7 7',close:'M6 6l12 12m0-12L6 18',
    map:'M3 4h6v6H3zM15 14h6v6h-6zM9 7h3a6 6 0 0 1 6 6v1',
    Business:'M3 4v16h18M7 16v-4m5 4V6m5 10V9',
    Portfolio:'M4 21V4h11v17m0-12h5v12M2 21h20M8 8h3M8 12h3M8 16h3',
    theme:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 3v18',
    next:'M9 5l7 7-7 7',info:'M12 21a9 9 0 1 0 0-18 9 9 0 1 0 0 18M12 11v5M12 8v.1',
    copy:'M8 8h12v13H8zM5 16H3V3h12v2'
  };
  function icon(name){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const p=document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    p.setAttribute('d',paths[name]||paths.map);svg.append(p);return svg;
  }
  function control(label,glyph,fn,compact=false){
    const b=button(compact?null:label,fn);
    b.prepend(icon(glyph));b.title=label;b.setAttribute('aria-label',label);
    return b;
  }
  const g=window.KEEL,units=window.keel.byId;
  const dlg=make('dialog',null,'spaceDialog topology');
  dlg.setAttribute('aria-label','Architecture');
  const head=make('header'),nav=make('nav'),body=make('div',null,'topoBody');
  const side=make('section'),search=make('input'),list=make('div'),content=make('section',null,'topoDetail');
  const project=make('div',null,'archBrand'),pages=make('div',null,'archModes'),tools=make('div',null,'archTools');
  const trail=[];
  let current,tab,page,scope='',filter='All';
  const back=control('Back','back',()=>{
    const s=trail.pop();
    if(s){show(s.tab,s.node,false,s.scope,s.q);mode(s.page)}
  },true);
  project.append(make('i'),make('strong','Keel'),make('span',g.meta.name));
  project.append(make('small','Community'));
  const close=control('Close','close',()=>dlg.close(),true);
  tools.append(control('Toggle light and dark theme','theme',()=>document.querySelector('[data-tool=theme]')?.click(),true),close);
  for(const [label,glyph] of [['Architecture','map'],['Business','Business'],['Portfolio','Portfolio'],['Insights','info']]){
    const b=control(label,glyph,()=>mode(label));b.dataset.mode=label;
    pages.append(b);
  }
  head.append(project,pages,tools);
  const searchBox=make('label',null,'archSearch');
  search.type='search';search.placeholder='Find a resource';search.setAttribute('aria-label',search.placeholder);
  searchBox.append(icon('search'),search,make('kbd','/'));
  const heading=make('div',null,'archIndex');
  side.append(searchBox,heading,list);
  const report=make('section',null,'archReport');
  body.append(side,content);dlg.append(head,nav,body,report);
  document.body.append(dlg);
  const file=x=>x.file?x.file+(x.line?':'+x.line:''):'';
  const imageType=n=>n.kind==='Table'?'table':category(n);
  function drawList(){
    const q=search.value.toLowerCase();
    const matches=lists[tab].filter(x=>(!scope||x.repo===scope)&&[x.name,x.kind,x.repo,x.file].join(' ').toLowerCase().includes(q));
    heading.replaceChildren(make('strong',tab==='Schema'?'Tables':'Resources'),make('span',matches.length.toLocaleString()));
    list.replaceChildren();
    if(scope)list.append(button(scope+' ×',()=>{scope='';drawList()}));
    if(!matches.length)list.append(make('p',q?'No matches. Try another name.':'No matching declarations.'));
    let count=0;
    function more(){
      for(const n of matches.slice(count,count+100)){
        const b=button(null,()=>show(tab,n,true,scope,search.value));
        b.setAttribute('aria-pressed',String(n===current));b.title=[n.name,n.repo,file(n)].filter(Boolean).join(' · ');
        const text=make('span',n.name);
        if(tab!=='Schema'&&tab!=='Organization')text.append(make('small',n.kind));
        b.append(icon(imageType(n)),text,make('b',adjacent.get(n.id).length));
        list.append(b);
      }
      count+=100;
      if(count<matches.length){
        const next=button('Show more',()=>{next.remove();more()});
        list.append(next);
      }
    }
    more();
  }
  search.oninput=drawList;
  const hints={
    Organization:'Select a repository to see cross-repository code links and candidate event flows. Name matches need verification.',
    Schema:'Foreign keys are declarations, with one-to-one or many-to-one taken from primary keys, unique constraints and indexes. Query joins show how SQL uses columns. SQL migrations apply in file order; supply a database export to check what is deployed.',
    Messaging:'Channels are grouped by literal name. Consumer groups, dead-letter and retry routes come from code and naming. Check broker, environment and topic overrides before relying on a path.',
    Contracts:'Definitions and candidate clients from source files. A matching name does not verify compatibility.',
    Infrastructure:'Resources declared in project files. These may differ from deployed infrastructure.',
    Locks:'Lock requests come from SQL. Only imported snapshots show observed waiting sessions. A wait alone does not prove a deadlock.',
    Code:'Source units with evidence in the architecture map.'
  };
  // A two-column projection keeps cycles and self-references visible without recursive layout.
  const kinds={
    Schema:['Foreign key','Query join'],
    Organization:['Cross-repository'],
    Infrastructure:['Builds from','Depends on','Runs role','Selects workloads','Resource reference'],
    Messaging:['Consumed by','Publishes','Publishes changes','Captures changes','Binds queue','Dead-letters to','Retries through'],
    Contracts:['Calls','Route match'],
    Locks:['Blocked by','Waiting on','Lock request']
  };
  function overview(key){
    const options=kinds[key]||[];
    const relevant=links.filter(e=>options.includes(e.kind));
    if(!relevant.length)return;
    const bar=make('nav'),area=make('div');
    const diagram=button('View all relationships',()=>{
      if(area.hidden){
        area.hidden=false;diagram.textContent='View selected resource';
        for(const child of content.children)if(child!==area&&!child.classList.contains('archTitle'))child.hidden=true;
        draw('All');
      }else show(key,current,false);
    });
    bar.append(diagram);area.hidden=true;content.append(bar,area);
    function draw(filter){
      area.replaceChildren();
      const tabs=make('nav');
      for(const type of ['All',...options.filter(k=>relevant.some(e=>e.kind===k))]){
        const pick=button(type,()=>draw(type));pick.setAttribute('aria-pressed',String(type===filter));tabs.append(pick);
      }
      const relationships=relevant.filter(e=>filter==='All'||filter===e.kind);
      const left=new Map(),right=new Map();
      const board=make('div',null,'relBoard');
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      board.append(svg);
      const hint=make('p','Select a resource for details. Hover or focus a name to highlight its connections.');
      area.append(tabs,hint,board);
      const paths=[];
      function highlight(id){
        let count=0;
        for(const [e,path] of paths){
          const active=id===e.source||id===e.target;
          path.style.opacity=id?(active?'1':'.06'):'.48';
          if(active)count++;
        }
        hint.textContent=id?byId.get(id).name+' · '+count+' relationships':'Left → right · '+paths.length+' relationships. Select a resource for evidence.';
      }
      for(const edge of relationships){
        for(const [id,col] of [[edge.source,left],[edge.target,right]]){
          if(col.has(id))continue;
          const n=byId.get(id),pos=col.size;
          const card=button(n.name,()=>show(category(n),n));
          card.append(make('small',[n.kind,n.repo].filter(Boolean).join(' · ')));
          card.title=n.name;
          card.style.top=(pos*86+8)+'px';
          card.style[col===left?'left':'right']='0';
          card.onmouseenter=card.onfocus=()=>highlight(id);
          card.onmouseleave=card.onblur=()=>highlight(null);
          board.append(card);col.set(id,pos*86+40);
        }
        const y1=left.get(edge.source),y2=right.get(edge.target);
        const line=document.createElementNS(svg.namespaceURI,'path');
        line.setAttribute('d','M0 '+y1+' C52 '+y1+' 48 '+y2+' 100 '+y2);
        line.setAttribute('vector-effect','non-scaling-stroke');
        const title=document.createElementNS(svg.namespaceURI,'title');
        title.textContent=[edge.kind,edge.detail,edge.evidence].filter(Boolean).join(' · ');
        line.append(title);svg.append(line);paths.push([edge,line]);
      }
      const height=Math.max(left.size,right.size)*86;
      board.style.height=height+'px';svg.setAttribute('viewBox','0 0 100 '+height);svg.setAttribute('preserveAspectRatio','none');
      highlight(null);
    }
  }
  function openUnit(id,dtab='overview'){
    dlg.close();window.keel.select(id,{dtab,fly:true});
  }
  function go(n){
    show(category(n),n);
    if(page!=='Architecture')mode('Architecture');
  }
  function show(key,node=lists[key][0],remember=true,repo='',q=''){
    if(remember&&tab&&(page!=='Architecture'||tab!==key||node!==current))trail.push({tab,node:current,scope,q:search.value,page});
    if(key!==tab){list.scrollTop=0;side.scrollTop=0}
    scope=repo;search.value=q;
    current=node;tab=key;back.disabled=!trail.length;
    nav.replaceChildren();
    for(const [name,items] of Object.entries(lists)){
      const b=control(name,name,()=>show(name));b.append(make('small',items.length));
      if(!items.length)b.dataset.empty='';
      b.setAttribute('aria-pressed',String(name===key));nav.append(b);
    }
    nav.querySelector('[aria-pressed=true]').scrollIntoView({block:'nearest',inline:'nearest'});
    drawList();content.replaceChildren();content.scrollTop=0;
    const top=make('div',null,'archTitle');
    const title=make('div');
    title.append(make('small',node?[node.repo,node.kind].filter(Boolean).join('  /  '):key),make('h2',node?.name||'No evidence yet'));
    top.append(back,title);content.append(top);
    const help=make('details',null,'archHelp');
    help.append(make('summary','How to read this'),make('p',hints[key]));
    if(warnings.length)help.append(make('p',warnings.length+' files skipped or partially parsed · '+warnings.join(', ')));
    if(!node){
      content.append(make('p',hints[key]),make('p','Check included files, ignored directories and dynamic configuration.'),help);
      return;
    }
    overview(key);
    const toggle=content.querySelector('nav button');
    if(toggle){
      toggle.prepend(icon('map'));
      toggle.parentElement.remove();
      top.append(toggle);
    }
    const edges=adjacent.get(node.id);
    const isCode=e=>['Reads','Writes'].includes(e.kind);
    const other=e=>byId.get(e.source===node.id?e.target:e.source);
    const groups=[
      ['All',()=>true],['Structure',e=>!isCode(e)],['Reads',e=>e.kind==='Reads'],['Writes',e=>e.kind==='Writes']
    ].filter(([,test])=>edges.some(test));
    filter=key==='Schema'&&edges.length>8&&edges.some(isCode)&&groups.some(([k])=>k==='Structure')?'Structure':'All';
    const strip=make('div',null,'archStrip');
    const diagram=make('div',null,'topoDiagram');
    let redraw;
    function render(){
      strip.replaceChildren();diagram.replaceChildren();
      if(edges.some(isCode)&&groups.length>1){
        for(const [name,test] of groups){
          const b=button(name,()=>{filter=name;render()});
          b.append(make('small',edges.filter(test).length));
          b.setAttribute('aria-pressed',String(filter===name));strip.append(b);
        }
      }else strip.append(make('span',edges.length+' mapped links'));
      strip.append(help);
      const focus=make('article');
      const caption=make('div',null,'archFocus');
      caption.append(icon(imageType(node)),make('strong',node.name));
      focus.append(caption);
      if(node.file)focus.append(make('p',file(node)));
      if(node.dropped)focus.append(make('small','Dropped · '+node.dropped,'flag'));
      else if(!node.declared&&!node.database&&node.repo)focus.append(make('small','Referenced only'));
      if(node.database)focus.append(make('small',node.database,node.database.startsWith('Matches')?'ok':'flag'));
      const delta=changed.get(node.id);
      if(delta)focus.append(make('small',(delta.change==='added'?'Added':'Changed')+' since '+changes.base,'changed'));
      const fields=Object.entries(node.fields);
      if(fields.length||delta?.fields.removed&&Object.keys(delta.fields.removed).length){
        const columns=make('section',null,'archFields');
        for(const [name,value] of fields){
          const col=make('div');
          col.append(make('span',name),make('small',value));
          if(value.includes('PK'))col.className='primaryKey';
          if(delta?.fields.added[name]!==undefined&&delta.change==='changed'){col.classList.add('added');col.title='Added since '+changes.base}
          if(delta?.fields.changed[name]){col.classList.add('modified');col.title='Was '+delta.fields.changed[name][0]}
          columns.append(col);
        }
        for(const [name,value] of Object.entries(delta?.fields.removed||{})){
          const col=make('div',null,'removed');col.title='Removed since '+changes.base;
          col.append(make('span',name),make('small',value));columns.append(col);
        }
        focus.append(columns);
      }
      if(node.indexes?.length){
        const keys=make('section',null,'archFields archKeys');
        keys.append(make('h4','Keys and indexes'));
        for(const k of node.indexes){
          const row=make('div');row.append(make('span',k.columns.join(', ')),make('small',k.kind));
          if(k.name)row.title=k.name;
          keys.append(row);
        }
        focus.append(keys);
      }
      for(const c of flagged.get(node.id)||[]){
        const note=make('p',null,'archNote '+c.level);
        note.append(make('strong',(c.level==='breaking'?'Breaking · ':'Risky · ')+c.title),make('span',c.detail));
        if(c.consumers.length)note.append(make('span','Used by '+c.consumers.slice(0,4).map(u=>u.name+(u.file?' ('+file(u)+')':'')).join(', ')));
        note.title=c.outside;focus.append(note);
      }
      for(const f of noted.get(node.id)||[]){
        const note=make('p',null,'archNote');
        note.append(make('strong',f.title),make('span',f.detail));note.title='Finding id for keel.json: '+f.id;
        focus.append(note);
      }
      if(node.unit)focus.append(control('Open source','Code',()=>openUnit(node.unit,'code')));
      if(key==='Organization'){
        const picks=resources.filter(n=>n.repo===node.repo&&n.kind!=='Repository');
        for(const group of Object.keys(lists)){
          const entries=picks.filter(x=>category(x)===group);
          if(entries.length)focus.append(control(group+' · '+entries.length,group,()=>show(group,entries[0],true,node.repo)));
        }
      }
      if(!fields.length&&!node.unit&&key!=='Organization')focus.append(make('p',node.kind));
      const visible=edges.filter(groups.find(([k])=>k===filter)?.[1]||(()=>true));
      const lanes=[];
      const points=new Map(), anchors=new Map();
      for(const col of focus.querySelectorAll('.archFields:not(.archKeys) div:not(.removed)'))anchors.set(col.firstChild.textContent,col);
      diagram.classList.toggle('solo',visible.length===0);
      for(const incoming of [true,false]){
        if(!incoming)diagram.append(focus);
        const lane=make('section',null,'archLane');
        const connections=visible.filter(e=>(incoming?e.target:e.source)===node.id);
        const grouped=new Map();
        for(const e of connections){
          const n=other(e);
          if(!grouped.has(n.id))grouped.set(n.id,[]);
          grouped.get(n.id).push(e);
        }
        const cap=make('h3',incoming?'Incoming':'Outgoing');
        cap.append(make('span',grouped.size));lane.append(cap);
        if(!grouped.size){
          lane.append(make('small',edges.length?'No links in this direction':'No relationships mapped','archEmpty'));
          if(!incoming&&key==='Schema'){
            const related=(data.journeys||[]).filter(w=>w.tables?.some(id=>tableFor(id)===node));
            const info=make('div',null,'archUsage');
            info.append(make('h3','Table usage'));
            for(const kind of ['Reads','Writes']){
              const calls=edges.filter(e=>e.kind===kind);
              if(!calls.length)continue;
              const line=button(null,()=>{filter=kind;render()});
              line.setAttribute('aria-pressed',String(filter===kind));
              line.append(make('span',kind==='Reads'?'Read references':'Write references'),make('strong',calls.length),icon('next'));
              info.append(line);
            }
            if(related.length)info.append(make('p','Possible writes from watched journeys'));
            for(const w of related){
              info.append(control(w.name,'Business',()=>{activeJourney=data.journeys.indexOf(w);mode('Business')}));
            }
            if(info.children.length>1)lane.append(info);
          }
        }
        let limit=4;
        // the open section's own relationships first, so Locks leads with lock links
        const own=batch=>batch.some(x=>(kinds[key]||[]).includes(x.kind))?0:1;
        const entries=[...grouped.values()].sort((a,b)=>own(a)-own(b));
        function more(start){
          for(const batch of entries.slice(start,limit)){
            const e=batch[0],n=other(e);
            const wrap=make('div',null,'archLink');
            const card=button(null,()=>go(n));
            const fk=batch.find(e=>e.kind==='Foreign key');
            if(fk){
              const parts=fk.detail.split(' · ')[0].split(' → ');
              const anchor=anchors.get(parts[incoming?1:0]);
              if(anchor)points.set(wrap,anchor);
            }
            const label=make('strong',n.name);
            const types=[...new Set(batch.map(x=>x.kind))].join(' · ');
            const kinds=make('small',types);
            if(batch.some(x=>VERIFY.test(x.evidence)))kinds.append(make('em','Verify'));
            else if(batch.every(x=>x.evidence==='Confirmed by team'))kinds.append(make('em','Confirmed','ok'));
            card.append(kinds,label);
            if(e.detail)card.append(make('span',e.detail));
            const proof=make('details');
            const summary=make('summary',batch.length===1?e.evidence:batch.length+' references');
            summary.title='Show evidence and source location';
            proof.append(summary);
            for(const item of batch){
              proof.append(make('small',[item.kind,item.detail,item.evidence,item.confidence ? "Evidence score "+item.confidence+"/100" : "",file(item)].filter(Boolean).join(' · ')));
            }
            wrap.append(card,proof);lane.append(wrap);
          }
          if(entries.length>limit){
            const next=button('Show '+Math.min(entries.length-limit,20)+' more',()=>{next.remove();const start=limit;limit+=20;more(start);connect()});
            lane.append(next);
          }
        }
        more(0);diagram.append(lane);lanes.push(lane);
      }
      function connect(){
        if(!diagram.isConnected||!diagram.clientWidth)return;
        diagram.querySelector('svg')?.remove();
        if(lanes[0].offsetLeft===focus.offsetLeft)return;
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
        svg.setAttribute('aria-hidden','true');
        diagram.prepend(svg);
        lanes.forEach((lane,i)=>{
          const x=focus.offsetLeft+(i?focus.offsetWidth:0);
          for(const el of lane.querySelectorAll('.archLink')){
            const anchor=points.get(el);
            const y=anchor?anchor.getBoundingClientRect().top+anchor.offsetHeight/2-diagram.getBoundingClientRect().top:focus.offsetTop+27;
            const end=lane.offsetLeft+(i?0:lane.offsetWidth),v=el.offsetTop+30;
            const mid=(x+end)/2;
            const path=document.createElementNS(svg.namespaceURI,'path');
            path.setAttribute('d','M'+x+' '+y+' C'+mid+' '+y+' '+mid+' '+v+' '+end+' '+v);
            path.setAttribute('class',i?'out':'in');svg.append(path);
            const pin=document.createElementNS(svg.namespaceURI,'circle');
            pin.setAttribute('cx',x);pin.setAttribute('cy',y);pin.setAttribute('r','3');svg.append(pin);
            const highlight=on=>{path.classList.toggle('active',on);anchor?.classList.toggle('connected',on)};
            el.onmouseenter=el.onfocusin=()=>highlight(true);
            el.onmouseleave=el.onfocusout=()=>highlight(false);
          }
        });
      }
      observer.disconnect();observer=new ResizeObserver(connect);observer.observe(diagram);
      if(redraw)diagram.removeEventListener('toggle',redraw,true);redraw=connect;diagram.addEventListener('toggle',connect,true);requestAnimationFrame(connect);
    }
    content.append(strip,diagram);render();
  }
  let observer=new ResizeObserver(()=>{});
  // Match an application table only within its own repository. Never guess between schemas.
  const tableKey=(repo,name)=>JSON.stringify([repo||g.meta.name,name]);
  const tables=new Map();
  for(const table of lists.Schema.filter(t=>t.declared&&!t.dropped)){
    const key=tableKey(table.repo,table.name);
    tables.set(key,tables.has(key)?null:table);
  }
  function tableFor(id){
    const unit=units.get(id);
    return unit&&tables.get(tableKey(unit.repo,unit.name));
  }
  let activeJourney=0;
  function traceEvidence(item,rt){
    const box=make('div',null,'traceEvidence');
    const rows=Object.entries(rt.writeAttempts||{});
    const matches=rows.filter(([id])=>item.tables.includes(id)).length;
    box.append(make('strong',g.meta.example?'Database attempts · synthetic demo trace':'Database attempts in traces'));
    if(!rows.length&&!rt.unresolvedWrites){
      box.append(make('p','Requests were sampled without linked database writes. Check database instrumentation and trace sampling.'));
      return box;
    }
    box.append(make('p',matches+' of '+item.tables.length+' predicted tables seen. A write attempt can still roll back.'));
    for(const [id,count] of rows){
      const node=tableFor(id);
      const predicted=item.tables.includes(id);
      const row=control(units.get(id)?.name||id,'table',()=>node?go(node):openUnit(id));
      row.disabled=!units.has(id);
      const status=count+(count===1?' attempt':' attempts')+' · '+(predicted?'Predicted':'Outside prediction');
      row.append(make('small',status));
      row.setAttribute('aria-label',row.title+', '+status);
      row.dataset.match=String(predicted);
      box.append(row);
    }
    if(rt.unresolvedWrites)box.append(make('p','Attempts without a unique table match: '+rt.unresolvedWrites+'. Check the schema and repository mapping.'));
    return box;
  }
  function journeyList(group,watched){
    const view=make('div',null,'journeyLayout');
    const choices=make('div',null,'journeyChoices'),panel=make('article');
    view.append(choices,panel);
    group.append(view);
    function inspect(index){
      activeJourney=index;
      const item=watched[index],ep=units.get(item.id),rt=g.runtime?.routes?.find(r=>r.id===item.id);
      for(const [i,b] of [...choices.children].entries())b.setAttribute('aria-pressed',String(i===index));
      panel.replaceChildren(make('h3',item.name),make('code',ep?.name||item.endpoint));
      if(!ep){
        panel.append(make('p',item.matches?'More than one endpoint matches. Set repo or use an exact route ID in keel.json.':'No route matched. Check the HTTP method and path in keel.json.'));
        return;
      }
      const metrics=make('div',null,'journeyFacts');
      for(const [label,value] of [['Linked tests',ep.tests??'Unknown'],['Potential writes',item.tables.length],['Request errors',rt?rt.failed+' / '+rt.count:'No sample']]){
        const stat=make('div');stat.append(make('small',label),make('strong',value));metrics.append(stat);
      }
      panel.append(metrics);
      const targets=make('div',null,'journeyTargets');
      for(const id of item.tables){
        const n=tableFor(id);
        const chip=control(units.get(id)?.name||id,'table',()=>n?go(n):openUnit(id));
        chip.title=n?'Inspect table relationships':'Inspect mapped code';
        chip.disabled=!units.has(id);targets.append(chip);
      }
      panel.append(make('small',item.tables.length?'Potential writes along mapped calls and jobs':'No writes identified along mapped calls'),targets);
      if(rt)panel.append(traceEvidence(item,rt));
      const evidence=Object.entries(item.paths||{});
      if(evidence.length){
        const proof=make('details',null,'journeyProof');
        proof.append(make('summary','Why these tables?'),make('p','One shortest path per table, inferred from code. Select a step to inspect it.'));
        for(const [,path] of evidence){
          const line=make('div');
          for(const [i,id] of path.entries()){
            const n=units.get(id);
            if(i)line.append(icon('next'));
            const step=button(n?.name||id,()=>openUnit(id));
            step.disabled=!n;
            step.title=n?.file?file(n):n?.name||id;
            line.append(step);
          }
          proof.append(line);
        }
        panel.append(proof);
      }
      const actions=make('div',null,'journeyActions');
      actions.append(control('Explore route','map',()=>openUnit(ep.id)),control('Review tests','Code',()=>openUnit(ep.id,'tests')));
      panel.append(actions);
    }
    for(const [i,w] of watched.entries()){
      const ep=units.get(w.id);
      const b=button(null,()=>inspect(i));
      const label=make('span',w.name);
      const status=!ep?'Check mapping':!Number.isFinite(ep.tests)?'Unknown':!ep.tests?'No linked test':ep.tests+' linked test'+(ep.tests===1?'':'s');
      label.append(make('small',status));b.append(icon('map'),label,icon('next'));
      if(!ep||ep.tests===0)b.classList.add('gap');
      choices.append(b);
    }
    inspect(activeJourney);

  }

  // Update only live cells, keeping the open proof, focus and scroll position.
  window.addEventListener('keel:activity',()=>{
    if(dlg.open&&page==='Insights')report.refreshActivity?.();
    if(!dlg.open||page!=='Business')return;
    const routes=g.runtime?.routes||[];
    const card=report.querySelector('.archStats button:last-child');
    if(card){
      card.querySelector('strong').textContent=routes.length||'—';
      card.lastElementChild.textContent=routes.length?'Routes in the sample':'No traffic supplied';
    }
    const item=data.journeys?.[activeJourney];
    const metrics=report.querySelector('.journeyFacts');
    if(!item||!metrics)return;
    const rt=routes.find(r=>r.id===item.id);
    metrics.lastElementChild.querySelector('strong').textContent=rt?rt.failed+' / '+rt.count:'No sample';
    const box=report.querySelector('.traceEvidence');
    if(box?.contains(document.activeElement))return;
    if(!rt){box?.remove();return}
    if(box)box.replaceWith(traceEvidence(item,rt));
    else report.querySelector('.journeyTargets')?.after(traceEvidence(item,rt));
  });
  function dashboard(){
    const portfolio=page==='Portfolio';
    report.replaceChildren();
    const box=make('div',null,'archBoard');
    const endpoints=[...units.values()].filter(n=>n.kind==='endpoint'&&n.change!=='removed');
    const watched=data.journeys||[];
    const observed=new Map((g.runtime?.routes||[]).map(r=>[r.id,r]));
    const reach=n=>Number.isFinite(n?.tests);
    const gaps=endpoints.filter(n=>n.tests===0);
    const matched=watched.filter(w=>w.matches===1);
    const ambiguous=links.filter(e=>VERIFY.test(e.evidence));
    const repos=lists.Organization;
    const cross=links.filter(e=>e.kind==='Cross-repository');
    box.append(make('small',portfolio?'COMMUNITY   /   PORTFOLIO':'COMMUNITY   /   BUSINESS VIEW','archEyebrow'),
      make('h1',portfolio?'Repository portfolio':'Customer journeys'),
      make('p',portfolio?'Repositories, the connections between them, and what needs attention. Everything comes from source files and the exports you supplied.':
        'See which actions have linked tests, what they may change and where evidence is missing.'));
    const stats=make('div',null,'archStats');
    function stat(title,value,note,warning=false){
      const card=button(null,()=>{});
      card.append(make('small',title),make('strong',value),make('small',note));
      card.classList.toggle('flag',warning);
      stats.append(card);
    }
    if(portfolio){
      stat('Repositories',repos.length,'Included in this map');
      stat('Findings',findings.length,findings.length?'Schema and messaging candidates':'None in this map',findings.length>0);
      stat('Needs verification',ambiguous.length,'Candidate or unresolved links',ambiguous.length>0);
      stat('Team corrections',(corrections.confirmed||0)+(corrections.ignored||0)+(corrections.hidden||0),
        corrections.unmatched?.length?corrections.unmatched.length+' rules matched nothing':'From keel.json',!!corrections.unmatched?.length);
    }else{
      stat('Journeys matched',watched.length?matched.length+' / '+watched.length:'—',watched.length?'Configured watch list':'No watch list configured');
      stat('APIs without linked tests',endpoints.some(reach)?gaps.length:'—',(k=>k+(k===1?' API':' APIs')+' analyzed')(endpoints.filter(reach).length),gaps.length>0);
      stat('Tables',lists.Schema.filter(n=>n.declared&&!n.dropped).length,'Current declarations');
      stat('Traffic observed',observed.size||'—',observed.size?'Routes in the sample':'No traffic supplied');
    }
    box.append(stats);
    const sections=[];
    const section=(title,text)=>{
      const group=make('section',null,'archReview');
      group.append(make('h2',title),make('p',text));box.append(group);sections.push(group);return group;
    };
    const row=(group,glyph,title,sub,badge,fn,warning=false)=>{
      const item=button(null,fn);
      const name=make('span');name.append(make('strong',title),make('small',sub));
      item.append(icon(glyph),name,make('em',badge,warning?'flag':''),icon('next'));group.append(item);
    };
    if(portfolio&&changes){
      const counts=changes.counts;
      const group=section('Changes since '+changes.base,counts.breaking+' breaking · '+counts.risky+' risky · '+counts.added+' added, '+counts.changed+' changed and '+counts.removed+
        ' removed contracts, tables and channels. Users come from the mapped repositories; clients outside them are not visible here.');
      if(!checks.length)group.append(make('p','Nothing breaking or risky found in contracts, schema or messaging.'));
      let shownChecks=0;
      function moreChecks(){
        for(const c of checks.slice(shownChecks,shownChecks+12)){
          const n=byId.get(c.resource);
          const sub=[c.detail,c.consumers.length?'Used by '+c.consumers.slice(0,3).map(u=>u.name).join(', '):'',c.file?file(c):''].filter(Boolean).join(' · ');
          row(group,category(c)||'Contracts',c.title+' · '+c.name,sub,c.level==='breaking'?'Breaking':'Risky',n?()=>go(n):null,true);
          if(!n){group.lastChild.disabled=true;group.lastChild.title='Removed in this change'}
          group.lastChild.classList.add(c.level);
        }
        shownChecks+=12;
        if(checks.length>shownChecks){const next=button('Show more changes',()=>{next.remove();moreChecks()});group.append(next)}
      }
      moreChecks();
    }
    if(portfolio){
      const found=section('Architecture findings','Review the source or supplied export before acting. Select a finding to see the affected resource.');
      const categories=new Map();
      for(const f of findings){
        const n=byId.get(f.resource);
        const name=n?category(n):'Other';
        if(!categories.has(name))categories.set(name,[]);
        categories.get(name).push(f);
      }
      let filtered=findings;
      if(categories.size>1){
        const filters=make('nav',null,'reportFilters');
        for(const [name,rows] of [['All',findings],...categories]){
          const item=button(name+' · '+rows.length,()=>{
            filtered=rows;shown=0;
            for(const b of filters.children)b.setAttribute('aria-pressed',String(b===item));
            found.querySelectorAll(':scope > button').forEach(b=>b.remove());moreFindings();
          });
          item.setAttribute('aria-pressed',String(name==='All'));filters.append(item);
        }
        found.append(filters);
      }
      if(!findings.length)found.append(make('p','No findings. Supply --schema-catalog to compare with the deployed database.'));
      const glyphs={'Foreign key without index':'Schema','Only in database':'Schema','Not in database export':'Schema'};
      let shown=0;
      function moreFindings(){
        for(const f of filtered.slice(shown,shown+12)){
          const n=byId.get(f.resource);
          row(found,glyphs[f.kind]||'Messaging',f.title+' · '+n.name,[f.detail,f.file?file(f):''].filter(Boolean).join(' · '),f.kind,()=>go(n),true);
          found.lastChild.title='Finding id for keel.json: '+f.id;
        }
        shown+=12;
        if(filtered.length>shown){const next=button('Show more findings',()=>{next.remove();moreFindings()});found.append(next)}
      }
      moreFindings();
      if(corrections.unmatched?.length)found.append(make('p','keel.json rules that matched nothing: '+corrections.unmatched.join(' · '),'flag'));
      const inventory=section('Repository inventory','Counts are based on resources in the selected repositories.');
      for(const repo of repos){
        const local=resources.filter(n=>n.repo===repo.name);
        const apis=endpoints.filter(n=>(n.repo||g.meta.name)===repo.name);
        const linked=cross.filter(e=>e.source===repo.id||e.target===repo.id);
        row(inventory,'Organization',repo.name,
          apis.length+' APIs · '+local.filter(n=>n.kind==='Table'&&n.declared).length+' tables · '+local.filter(n=>category(n)==='Infrastructure').length+' infrastructure resources',
          linked.length+' connections',()=>go(repo));
      }
      const review=section('Verify these connections','Shared names can refer to different clusters or environments. Open the source resource to review evidence.');
      if(!ambiguous.length)review.append(make('p','No candidate links flagged by this analysis. Dynamic relationships may be missing.'));
      for(const e of ambiguous.slice(0,30)){
        const src=byId.get(e.source),dst=byId.get(e.target);
        row(review,'map',src.name+' → '+dst.name,[e.kind,e.detail,file(e)].filter(Boolean).join(' · '),e.evidence,()=>go(src),true);
      }
      if(ambiguous.length>30)review.append(make('p','Showing the first 30 of '+ambiguous.length+' candidates.'));
    }else{
      const journeys=section('Watch list','Choose an action to see its route, tests and possible database changes.');
      if(!watched.length)journeys.append(make('pre','Add a watch list to keel.json and rebuild the map.\n'+JSON.stringify({watch:[{name:'Example journey',endpoint:endpoints[0]?.name||'POST /orders'}]},null,2)));
      if(watched.length)journeyList(journeys,watched);
      const next=section('Test gaps to review','Routes without linked tests, with configured journeys first. Static analysis can miss tests.');
      const focus=new Set(matched.map(w=>w.id));
      if(!gaps.length)next.append(make('p',endpoints.some(reach)?'No gaps identified among routes with test evidence.':'No endpoints with test evidence.'));
      function more(start){
        const sorted=[...gaps].sort((a,b)=>Number(focus.has(b.id))-Number(focus.has(a.id)));
        for(const n of sorted.slice(start,start+5))row(next,'Code',n.name,n.file||'No file recorded','Review tests',()=>openUnit(n.id,'tests'));
        if(sorted.length>start+5){
          const expand=button('Show more routes',()=>{expand.remove();more(start+5)});
          next.append(expand);
        }
      }
      more(0);
      const impact=control('Open business impact scenarios','Business',()=>{dlg.close();document.querySelector('#business').click()});
      box.append(impact);
    }
    if(warnings.length){
      const skipped=make('details');skipped.append(make('summary',warnings.length+' files skipped or partially parsed'),make('p',warnings.join(' · ')));box.append(skipped);
    }
    const destinations=portfolio?['Repository inventory','Architecture findings','Verify these connections','Team corrections']:['Watch list','Test gaps to review',null,null];
    [...stats.children].forEach((card,i)=>{
      const target=sections.find(s=>s.querySelector('h2').textContent===destinations[i]);
      if(target){
        card.title='Go to '+destinations[i];
        card.onclick=()=>{target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})};
      }else if(!portfolio){
        card.onclick=()=>{mode('Architecture');show('Schema')};
        card.title='Explore table structure';
        if(i===3){
          card.title='Open traffic monitor';
          card.onclick=()=>{dlg.close();document.querySelector('[data-tab=evidence]')?.click()};
        }
      }else{
        const info=make('section');
        info.replaceChildren(...card.childNodes);info.className=card.className;card.replaceWith(info);
      }
    });
    report.append(box);report.scrollTop=0;
    const selected=box.querySelector('.journeyChoices [aria-pressed=true]');
    if(selected){
      const area=selected.parentElement;
      area.scrollTop=selected.getBoundingClientRect().top-area.getBoundingClientRect().top-10;
    }
  }
  function mode(label){
    page=label;
    for(const b of pages.children)b.setAttribute('aria-pressed',String(b.dataset.mode===label));
    nav.hidden=body.hidden=label!=='Architecture';report.hidden=!body.hidden;
    if(label==='Insights')window.keelInsights(report,go,openUnit);
    else if(body.hidden)dashboard();
    else if(!tab)show('Organization');
  }
  dlg.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.key==='/'&&!body.hidden&&e.target!==search){e.preventDefault();search.focus()}
    if(e.key==='Escape'&&search.value&&e.target===search){e.preventDefault();search.value='';drawList()}
  });
  dlg.onclose=()=>observer.disconnect();
  window.keelArchitecture=target=>{
    trail.length=0;search.value='';
    const key=location.hash.slice(1),n=byId.get(target);
    dlg.showModal();
    mode(n?'Architecture':['Business','Portfolio','Insights'].includes(key)?key:'Architecture');
    if(n)show(category(n),n,false);
    else show(Object.hasOwn(groups,key)?key:'Organization',undefined,false);
    if(body.hidden)report.scrollTop=0;
    pages.querySelector('[aria-pressed=true]').focus({preventScroll:true});
  };
  document.addEventListener('click',e=>{const t=e.target.closest('[data-architecture]');if(t)window.keelArchitecture(t.dataset.architecture)});
  if(new URLSearchParams(location.search).has('architecture'))window.keelArchitecture();
})();
