// A bounded, source-backed view of the immediate neighbours of a request.
// The search shortcut as people know it: ⌘ K on a Mac, Ctrl K on Windows and Linux (both keys work everywhere).
const MOD_KEY = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';
(() => {
  const {byId, state, select, startTour, goTab, applyView} = window.keel;
  const g = window.KEEL;
  const $ = s => document.querySelector(s);
  const paths = {
    routes:'M5 5h3a4 4 0 0 1 4 4v6a4 4 0 0 0 4 4h3M12 12l7-7M15 5h4v4M3 3h4v4H3z',
    brief:'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z',
    impact:'M6 3v12m12-6v1c0 5-12 1-12 7M3 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    work:'M2 12h5l3-8 4 16 3-8h5',
    explore:'M4 4h6l3 3h8v13H4zM4 10h17',
    tests:'M8 3h8M10 3v7L4 20h16l-6-10V3M8 14h8',
    issues:'M12 3 2 20h20L12 3zM12 9v4m0 3v.2',
    people:'M15 20v-2a6 5 0 0 0-12 0v2M9 4a3.5 3.5 0 1 0 .01 0M16 5a3 3 0 0 1 0 6M18 14q4 0 4 6',
    screen:'M3 4h18v13H3zM8 21h8m-4 0v-4',
    api:'M8 8l-5 4 5 4m8-8 5 4-5 4M14 4l-4 16',
    server:'M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1',
    data:'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
    search:'M17 17l5 5M3 10.5a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0',
    map:'M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2zM9 3v15M15 6v15',
    '3d':'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
    system:'M9 3h6v6H9zM2 16h7v5H2zM15 16h7v5h-7zM12 9v4M5 16v-3h14v3'
  };
  function icon(key){
    return `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]||paths.routes}"/></svg>`;
  }
  const esc = v => String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const incoming=new Map(), outgoing=new Map();
  for(const edge of g.edges){
    if(edge.kind==='tests'||edge.change==='removed') continue;
    const a=edge.source.id||edge.source, b=edge.target.id||edge.target;
    if(!byId.has(a)||!byId.has(b)||a===b) continue;
    for(const [index,key,id] of [[incoming,b,a],[outgoing,a,b]]){
      if(!index.has(key)) index.set(key,new Map());
      index.get(key).set(id,edge.kind);
    }
  }
  const eps=[...byId.values()].filter(n=>n.kind==='endpoint'&&n.change!=='removed');
  const score=n=> (incoming.has(n.id)?100:0) + (outgoing.get(outgoing.get(n.id)?.keys().next().value)?.size||0);
  eps.sort((a,b)=>score(b)-score(a));
  let route=eps.find(n=>n.id==='ep:POST /api/orders/checkout')||eps[0];
  const pane=document.createElement('section');
  pane.id='journey';
  document.body.append(pane);
  const heading=document.createElement('div');
  heading.id='panelTitle';
  $('.search').before(heading);
  $('.search').insertAdjacentHTML('afterbegin',icon('search'));
  const rail=$('#tabs');
  $('#left').before(rail);
  const nav=document.createElement('button');
  nav.id='navToggle';nav.title='Toggle sidebar';nav.setAttribute('aria-label',nav.title);
  nav.innerHTML='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M10 4v16"/></svg>';
  nav.onclick=()=>document.body.classList.toggle('fold');
  $('.brand').prepend(nav);
  function decorate(){
    for(const b of document.querySelectorAll('#tabs button,#views button')){
      if(!b.querySelector('svg'))b.insertAdjacentHTML('afterbegin',icon(b.dataset.tab||b.dataset.view));
    }
    const active=rail.querySelector('.on .l');
    heading.textContent=active?.textContent||'Overview';
    $('#q').placeholder=state.tab==='routes'?'Find an endpoint…':'Search this map…';

    if(state.tab==='routes' && state.view==='map') requestAnimationFrame(()=>wire(pane.links||[]));
  }
  const observer=new MutationObserver(decorate);
  for(const id of ['#views','#tabs']) observer.observe($(id),{childList:true});
  let filter='All';
  function listRoutes(){
    const hits=eps.filter(n=>n.name.toLowerCase().includes(state.q||'') && (filter==='All'||(filter==='Untested'?!n.tests:!incoming.has(n.id))));
    const key=JSON.stringify([filter,state.q,route?.id]);
    const list=$('#list');
    if(list.dataset.routes===key && list.querySelector('.switcher'))return;
    list.dataset.routes=key;
    $('#list').innerHTML=`<div class="switcher">${['All','Untested','No caller'].map(f=>`<button data-filter-route="${f}" aria-pressed="${filter===f}">${f}</button>`).join('')}</div><div class="routeCount">Endpoints <span>${hits.length}</span></div>`+hits.map(n=>
      `<button data-route="${esc(n.id)}" class="routeItem ${route===n?'chosen':''}" title="${esc(n.name)}"><b class="v-${esc(n.method)}">${esc(n.method)}</b><span>${esc(n.path).replaceAll('/', '<wbr>/')}</span><i>${route===n?'›':''}</i></button>`).join('')+(hits.length?'':'<div class="note">No matching endpoints</div>');
  }
  function draw(){
    if(!route)return;
    const rows=[], links=[];
    const children=(parent,index,max)=>[...(index.get(parent.id)||[])].slice(0,max).map(([id,kind])=>{
      links.push(index===incoming?[id,parent.id,kind]:[parent.id,id,kind]);return byId.get(id);
    });
    const callers=children(route,incoming,3);
    if(callers.length===1)rows.push(children(callers[0],incoming,3));
    rows.push(callers,[route]);
    const handler=children(route,outgoing,3);
    rows.push(handler);
    if(handler.length===1){
      const all=[...(outgoing.get(handler[0].id)||[])];
      const chosen=all.filter(([,k])=>k!=='depends').sort((a,b)=>Number(b[1]==='writes')-Number(a[1]==='writes'));
      const targets=[...new Map([...chosen.slice(0,2),...chosen.filter(([,k])=>k==='calls').slice(0,2),...chosen,...all])].slice(0,4);
      rows.push(targets.map(([id,k])=>{links.push([handler[0].id,id,k]);return byId.get(id)}));
    }
    const colors=['#83baff','#b09bff','#62e8c5','#f5bb73','#77ceef','#b4de7e'];
    const labels=['Interface','Client','Endpoint','Server','Data','Test'];
    const glyphs=['screen','api','routes','server','data','tests'];
    const node=n=>{
      const f=n.kind==='handler'?3:n.layer??3, c=colors[f], kind=n.kind==='external'?'External':n.kind==='table'?'Table':labels[f];
      return `<button class="unitCard ${n===route?'primary':''}" data-unit="${esc(n.id)}" style="--t:${c}" title="${esc(n.name)}"><span>${icon(glyphs[f])}</span><div><small>${esc(n===route?n.method:kind)}</small><strong>${esc(n===route?n.path:n.name.split('.').pop())}</strong></div></button>`;
    };
    pane.innerHTML=`<div class="flowHeader"><div><small>REQUEST FLOW${callers.length?'':' · NO CALLER MAPPED'}</small><h2 title="${esc(route.name)}"><b>${esc(route.method)}</b> ${esc(route.path)}</h2></div><button id="walkNow">▷ &nbsp; Walk through</button></div>
      <div class="flowBody"><div class="flowSheet"><svg id="wires"></svg>${rows.filter(r=>r.length).map(r=>`<div class="flowRow">${r.map(node).join('')}</div>`).join('')}</div></div>
      <div class="flowBottom"><span>${links.length} selected links · inferred from source</span><button id="showAll">Full map ↗</button><button id="flowTests">${route.tests||0} linked test${route.tests===1?"":"s"} →</button></div>`;
    requestAnimationFrame(()=>wire(links));
    pane.links=links;
  }
  function wire(links){
    const canvas=$('#wires');
    if(!canvas||!canvas.clientWidth)return;
    const origin=canvas.getBoundingClientRect();
    const rects=new Map([...pane.querySelectorAll('[data-unit]')].map(el=>[el.dataset.unit,el.getBoundingClientRect()]));
    canvas.innerHTML=links.map(([a,b,k],i)=>{
      const from=rects.get(a), to=rects.get(b);
      const x=from.left+from.width/2-origin.left,y=from.bottom-origin.top,u=to.left+to.width/2-origin.left,v=to.top-origin.top,m=(y+v)/2;
      const d=`M${x} ${y} C${x} ${m+8} ${u} ${m-8} ${u} ${v}`;
      const col=k==='writes'?'#6bcaff':k==='calls'?'#aa98ff':'#60e8c0';
      const tag=Math.abs(x-u)<1 && v-y>28 ? `<text x="${x+13}" y="${m+4}" fill="#96a6ba" font-size="11" font-family="system-ui">${esc(k==='http'?'HTTP request':k==='handles'?'Handled by':k)}</text>`:'';
      return `${tag}<path d="${d}" stroke="${col}" stroke-opacity=".59" stroke-width="1.5" fill="none"/><circle cx="${u}" cy="${v}" r="3" fill="${col}"/><circle r="2.7" fill="${col}" class="spark"><animateMotion path="${d}" dur="2.6s" begin="-${i*.31}s" repeatCount="indefinite"/></circle>`;
    }).join('');
  }
  new ResizeObserver(()=>wire(pane.links||[])).observe(pane);
  function focus(n){
    route=n;
    if(state.view==='3d'){select(n.id,{fly:true});draw();return}
    if(state.sel)select(null);
    listRoutes();draw();
    if(innerWidth<800)document.body.classList.add('fold');
  }
  $('#list').addEventListener('click',e=>{
    const pick=e.target.closest('[data-filter-route]');
    if(pick){filter=pick.dataset.filterRoute;listRoutes();return}
    const id=e.target.closest('[data-route]')?.dataset.route;
    if(id)focus(byId.get(id));
  });
  pane.onclick=e=>{
    const id=e.target.closest('[data-unit]')?.dataset.unit;
    if(id){
      if(document.body.classList.contains('focus'))$('#tools [data-tool=focus]').click();
      select(id,{reveal:false});
    }
    if(document.body.classList.contains('focus') && (e.target.closest('#flowTests')||e.target.closest('#showAll')))$('#tools [data-tool=focus]').click();
    if(e.target.closest('#flowTests'))select(route.id,{dtab:'tests',reveal:false});
    if(e.target.closest('#showAll')){goTab('explore');select(route.id);window.keelAtlas.showFlow(route.id)}
    if(e.target.closest('#walkNow')){select(route.id);startTour()}
  };
  // Moving to 3D or System keeps the endpoint chosen in Flows: 3D opens on its request path, not the whole map.
  let lastView=document.body.dataset.view;
  new MutationObserver(()=>{
    const view=document.body.dataset.view;
    if(view===lastView)return;
    const from=lastView;lastView=view;
    if(view==='3d' && from==='map' && state.tab==='routes' && route && !state.sel && !state.tour)
      requestAnimationFrame(()=>select(route.id,{fly:true}));
  }).observe(document.body,{attributes:true,attributeFilter:['data-view']});
  rail.addEventListener('click',e=>{
    const key=e.target.closest('button')?.dataset.tab;
    if(!key)return;
    if(key==='routes' && state.sel)select(null);
    document.body.classList.remove('fold');
    if(key==='routes')applyView('map');
  });

  window.routeList=listRoutes;
  window.keelFlowRoute=()=>route;
  const narrow=matchMedia('(max-width:800px)');
  narrow.addEventListener('change',()=>document.body.classList.toggle('fold',narrow.matches));
  if(narrow.matches)document.body.classList.add('fold');
  $('#views').addEventListener('click',()=>{if(innerWidth<800)document.body.classList.add('fold')});
  $('#gauges').addEventListener('click',()=>{document.body.classList.remove('fold');if(state.view==='system')applyView('map')});
  document.addEventListener('keydown',e=>{if(e.key==='/' && state.view!=='system')document.body.classList.remove('fold')});
  if(g.meta.mappingOnly){
    $('#gauges').innerHTML='<span class="mappingOnly">Mapping only · issue checks off</span>';
  }
  if(route&&!location.hash&&!location.search&&!g.diff&&!g.config?.ui?.defaultTab&&state.view==='map')goTab('routes');
  decorate();draw();
})();

// Workspace controls are shared by all renderers. Preferences contain no project data.
(() => {
  const {byId,state,select,goTab,applyView,graph}=window.keel;
  const $=s=>document.querySelector(s);
  const root=document.documentElement, body=document.body;
  const pref=k=>localStorage.getItem('keel.ui.'+k);
  const save=(k,v)=>localStorage.setItem('keel.ui.'+k,v);
  const symbols={
    search:'M17 17l5 5M3 10.5a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0',
    theme:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0',
    focus:'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    present:'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5',
    motion:'M3 6h6m-7 6h5m-4 6h6M11 5l10 7-10 7Z',
    share:'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    help:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17v.5'
  };
  const icon=k=>`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${symbols[k]}"/></svg>`;
  const bar=document.createElement('div');bar.id='tools';
  const labels={search:`Search everything (${MOD_KEY} K)`,share:'Copy a link to this view',focus:'Focus on the current view',theme:'Light theme',motion:'Reduce motion',present:'Present full screen',help:'Keyboard shortcuts (?)'};
  bar.innerHTML=Object.keys(labels).map(k=>`<button data-tool="${k}" title="${labels[k]}" aria-label="${labels[k]}">${icon(k)}${k==='search'?`<kbd>${MOD_KEY} K</kbd>`:''}</button>`).join('');
  $('#top').append(bar);
  const flag=(k,on)=>{body.classList.toggle(k,on);bar.querySelector('[data-tool='+k+']').setAttribute('aria-pressed',on)};
  const theme=on=>{
    flag('theme',on);window.keelAtlas?.draw();root.style.colorScheme=on?'light':'dark';
    if(state.view==='3d'){graph.backgroundColor(on?'#edf2f7':'#0b0e15');graph.linkColor(graph.linkColor());window.keel.repaint?.()}
    window.keel?.refresh?.();  // units drawn in the theme's "not the point" grey change colour too
  };
  const motion=on=>{
    flag('motion',on);
    if(on)graph.controls().autoRotate=false;
    else if(!state.tour)graph.controls().autoRotate=$('#spin').checked;
    if(state.view==='3d')graph.linkDirectionalParticles(graph.linkDirectionalParticles());
    document.querySelectorAll('#wires').forEach(el=>on?el.pauseAnimations():el.unpauseAnimations());
  };
  theme(pref('theme')==='1');
  motion(pref('motion')===null?matchMedia('(prefers-reduced-motion: reduce)').matches:pref('motion')==='1');
  let wasIsolated=false;
  const focus=on=>{
    if(on===body.classList.contains('focus'))return;
    flag('focus',on);
    if(on)wasIsolated=state.isolate;
    if(state.view==='3d'){
      state.isolate=on?!!state.flow:wasIsolated;
      window.keel.refresh();requestAnimationFrame(window.keel.fit);
    }else if(on&&state.view==='map'&&state.sel&&state.tab!=='routes')window.keelAtlas.showFlow(state.sel);
  };
  const present=async()=>{
    if(document.fullscreenElement){await document.exitFullscreen();return}
    if(body.classList.contains('present')){flag('present',false);return}
    flag('present',true);
    try{await root.requestFullscreen()}catch{ /* CSS presentation remains available */ }
  };
  document.addEventListener('fullscreenchange',()=>flag('present',!!document.fullscreenElement));
  body.insertAdjacentHTML('beforeend','<button id="exitPresent">Exit presentation · Esc</button><dialog id="palette" aria-label="Search Keel"><form><label>'+icon('search')+'<input aria-label="Search" autocomplete="off" placeholder="Search routes, functions, people or actions…"></label><button type="button" aria-label="Close search">Esc</button></form><section></section><footer>↑ ↓ Navigate　 ↵ Open　 Esc Close</footer></dialog>');
  $('#exitPresent').onclick=present;
  const dialog=$('#palette'),field=$('#palette input'),results=$('#palette section');
  const actions={
    search:()=>{dialog.showModal();field.value='';search();field.focus()},
    theme:()=>{theme(!body.classList.contains('theme'));save('theme',+body.classList.contains('theme'))},
    motion:()=>{motion(!body.classList.contains('motion'));save('motion',+body.classList.contains('motion'))},
    focus:()=>focus(!body.classList.contains('focus')),present,
    share:()=>shareView(),help:()=>showHelp()
  };
  bar.onclick=e=>{const k=e.target.closest('button')?.dataset.tool;if(k)actions[k]()};
  const index=[];
  const add=(title,kind,run,extra='')=>index.push({title,kind,run,match:(title+' '+kind+' '+extra).toLowerCase()});
  for(const k of ['share','focus','theme','motion','present','help'])add(labels[k],'Workspace',actions[k]);
  for(const b of document.querySelectorAll('#views button'))add(b.innerText,'View',()=>applyView(b.dataset.view));
  function openTab(tab){
    if(state.view==='system')applyView('map');
    focus(false);body.classList.remove('fold');select(null);goTab(tab);
  }
  for(const b of document.querySelectorAll('#tabs button'))add(b.querySelector('.l').textContent,'Section',()=>openTab(b.dataset.tab));
  for(const f of window.KEEL.findings||[]){
    add(f.title,'Issue · '+f.severity,()=>{openTab('issues');window.keel.showIssue(f)},[f.category,f.rule,f.file,f.owner].join(' '));
  }
  for(const name of new Set([...byId.values()].flatMap(n=>(n.owners||[]).map(o=>o.name))))add(name,'Person',()=>{
    openTab('people');$('#q').value=name;$('#q').dispatchEvent(new Event('input'));
    [...document.querySelectorAll('[data-author]')].find(el=>el.dataset.author===name)?.click();
  });
  for(const n of byId.values())add(n.name,n.kind,()=>{
    focus(false);
    if(state.view==='system')applyView('map');
    if(state.tab==='routes')goTab('explore');
    select(n.id,{fly:true});
  },n.file||'');
  let cursor=0,hits=[];
  function highlight(){
    [...results.children].forEach((el,i)=>el.classList.toggle('chosen',i===cursor));
    results.children[cursor]?.scrollIntoView({block:'nearest'});
  }
  function search(){
    const term=field.value.trim().toLowerCase();
    hits=[];
    for(const entry of index){
      if(entry.match.includes(term))hits.push(entry);
      if(hits.length===50)break;
    }
    results.replaceChildren();cursor=0;
    if(!hits.length)results.textContent='No matches. Try a shorter name or file path.';
    for(const item of hits){
      const button=document.createElement('button'),type=document.createElement('small');
      button.textContent=item.title;type.textContent=item.kind;button.append(type);
      button.onclick=()=>{dialog.close();item.run()};results.append(button);
    }
    highlight();
  }
  field.oninput=search;
  $('#palette form').onsubmit=e=>{e.preventDefault();results.children[cursor]?.click()};
  $('#palette form button').onclick=()=>dialog.close();
  document.addEventListener('keydown',e=>{
    if(document.querySelector('.spaceDialog[open],.nodeMenu:not([hidden])'))return;
    if(dialog.open){
      e.stopImmediatePropagation();
      if(e.key==='Escape'){e.preventDefault();dialog.close()}
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();cursor=Math.max(0,Math.min(hits.length-1,cursor+(e.key==='ArrowDown'?1:-1)));highlight()}
      return;
    }
    if(e.key==='Escape'&&body.classList.contains('present')){flag('present',false);e.stopImmediatePropagation();return}
    if(state.tour)return;
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();e.stopImmediatePropagation();actions.search();return}
    if(e.key==='Escape'&&body.classList.contains('focus')){focus(false);e.stopImmediatePropagation();return}
    if(e.target.closest('input,select,textarea,[contenteditable]'))return;
    if(e.key==='Enter'&&e.target.matches('[role=button]:not(button)')){e.preventDefault();e.target.click()}
    if(e.key==='f'&&!e.metaKey&&!e.ctrlKey&&!e.altKey)actions.focus();
    if(e.key==='?'){e.preventDefault();showHelp()}
  },true);
  // Copy a link to exactly what is on screen: the view, the tab, the selected unit
  function toast(text){
    const t=document.createElement('div');t.className='toast';t.setAttribute('role','status');t.textContent=text;
    document.body.append(t);setTimeout(()=>t.classList.add('out'),1500);setTimeout(()=>t.remove(),1900);
  }
  async function shareView(){
    const link=window.keel.link();
    try{await navigator.clipboard.writeText(link)}catch{const ta=document.createElement('textarea');ta.value=link;document.body.append(ta);ta.select();document.execCommand('copy');ta.remove()}
    toast(location.protocol==='file:'?'Link copied: it opens on this computer':'Link copied');
  }
  // ? : every shortcut on one card
  const help=document.createElement('dialog');help.className='helpDialog';help.setAttribute('aria-label','Keyboard shortcuts');
  const keys=[['Views',[['1','Map'],['2','3D'],['3','System']]],
    ['Find',[[`${MOD_KEY} K`,'Search everything'],['/','Search this list'],['Esc','Close, or go up a level']]],
    ['Walk through a request',[['← →','Previous or next step'],['Space','Play or pause']]],
    ['Map',[['+ −','Zoom'],['0','Fit everything'],['Backspace','Up one level']]],
    ['Other',[['F','Focus on the view'],['?','This list']]]];
  help.innerHTML=`<header><b>Keyboard shortcuts</b><button aria-label="Close">✕</button></header><div class="helpGrid">${keys.map(([t,rows])=>`<section><small>${t}</small>${rows.map(([k,d])=>`<div><span>${k.split(' ').map(x=>`<kbd>${x}</kbd>`).join('')}</span>${d}</div>`).join('')}</section>`).join('')}</div>`;
  help.querySelector('button').onclick=()=>help.close();
  help.addEventListener('click',e=>{if(e.target===help)help.close()});
  document.body.append(help);
  function showHelp(){help.open?help.close():help.showModal()}
  for(const side of ['left','right']){
    const grip=document.createElement('div');grip.className='splitter '+side;
    grip.setAttribute('aria-valuemin','270');grip.setAttribute('aria-valuemax',Math.floor(innerWidth*.46));grip.setAttribute('aria-valuenow',$('#'+side).offsetWidth||440);
    grip.setAttribute('role','separator');grip.setAttribute('aria-label','Resize '+side+' panel');grip.setAttribute('aria-orientation','vertical');grip.tabIndex=0;body.append(grip);
    function resize(value){
      const size=Math.round(Math.max(270,Math.min(innerWidth*.46,value)));
      root.style.setProperty('--'+side+'-w',size+'px');save(side,size);grip.setAttribute('aria-valuenow',size);
    }
    if(pref(side)&&innerWidth>800)resize(+pref(side));
    grip.onpointerdown=e=>grip.setPointerCapture(e.pointerId);
    grip.onpointerup=()=>window.keel.fit();
    grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))resize(side==='left'?e.clientX-$('#tabs').offsetWidth:innerWidth-e.clientX)};
    grip.ondblclick=()=>resize(side==='left'?330:440);
    grip.onkeydown=e=>{if(e.key.startsWith('Arrow'))resize($('#'+side).offsetWidth+((e.key==='ArrowRight')===(side==='left')?20:-20))};
  }
  $('#navToggle').addEventListener('click',()=>{focus(false);if(innerWidth>800)save('fold',+body.classList.contains('fold'))});
  if(innerWidth>800&&pref('fold')==='1')body.classList.add('fold');
  for(const k of ['labels','colorMode']){
    const input=$('#'+k);
    if([...input.options].some(o=>o.value===pref(k))){input.value=pref(k);input.dispatchEvent(new Event('change'))}
    input.addEventListener('change',()=>save(k,input.value));
  }
  new MutationObserver(()=>{theme(body.classList.contains('theme'));if(body.classList.contains('motion'))motion(true)}).observe(body,{attributes:true,attributeFilter:['data-view']});
  const enhance=()=>{
    for(const b of document.querySelectorAll('#views button,#tabs button'))b.setAttribute('aria-pressed',String(b.classList.contains('on')));
    for(const el of document.querySelectorAll('.row[data-id]:not([tabindex]),.gauge:not([tabindex]),div[data-goto]:not([tabindex])')){
      el.tabIndex=0;el.setAttribute('role','button');
    }
  };
  new MutationObserver(enhance).observe($('#list'),{childList:true});enhance();
})();

// Shared pointer and keyboard help, including controls that are rebuilt on selection.
(() => {
  const tip=document.createElement('div');
  tip.id='controlHelp';
  tip.role='tooltip';
  tip.hidden=true;
  document.body.append(tip);
  const tools={
    search:[`Search · ${MOD_KEY} K`,'Find an API, function, issue or person.'],
    theme:['Light theme','Switch the workspace to light colours.','Dark theme','Switch the workspace to dark colours.'],
    focus:['Focus mode','Hide panels and centre the current view.','Exit focus · Esc','Bring the workspace panels back.'],
    motion:['Reduce motion','Stop automatic rotation and moving dots. Simulation results stay the same.','Restore motion','Allow moving dots and camera transitions again.'],
    present:['Present full screen','Hide the toolbar and panels. Press Esc to return.','Exit presentation','Return to the workspace.']
  };
  let active, timer;
  function hide(){
    clearTimeout(timer);
    active?.removeAttribute('aria-describedby');
    active=null;
    tip.hidden=true;
  }
  function show(event){
    const button=event.target.closest?.('#top button,#tabs button,#atlas-zoom button,[data-eye],.sys-zoom button,#right button[title],#right button[data-help]');
    if(!button || button===active)return;
    hide();
    const tool=tools[button.dataset.tool];
    const offset=tool?.length===4&&button.getAttribute('aria-pressed')==='true'?2:0;
    if(button.title){button.dataset.help=button.title;button.removeAttribute('title')}
    const title=tool?.[offset]||button.dataset.help||button.getAttribute('aria-label')||button.querySelector('.l')?.textContent;
    if(!title)return;
    active=button;
    timer=setTimeout(()=>{
      if(!button.isConnected)return hide();
      const rect=button.getBoundingClientRect();
      const label=document.createElement('strong');
      label.textContent=title;
      tip.replaceChildren(label,tool?.[offset+1]||'');
      tip.hidden=false;
      if(button.closest('#tabs')){
        // beside the rail, so the tip never covers the next section's label
        tip.style.left=(rect.right+8)+'px';
        tip.style.top=Math.max(8,Math.min(innerHeight-tip.offsetHeight-8,rect.top+(rect.height-tip.offsetHeight)/2))+'px';
      }else{
        tip.style.left=Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,rect.left+(rect.width-tip.offsetWidth)/2))+'px';
        tip.style.top=(rect.bottom+tip.offsetHeight+12<innerHeight?rect.bottom+8:rect.top-tip.offsetHeight-8)+'px';
      }
      button.setAttribute('aria-describedby',tip.id);
    },180);
  }
  for(const event of ['pointerover','focusin'])document.addEventListener(event,show);
  for(const event of ['pointerout','focusout'])document.addEventListener(event,e=>{
    if(active&&!active.contains(e.relatedTarget))hide();
  });
  for(const event of ['pointerdown','keydown','scroll','resize'])window.addEventListener(event,hide,true);
  document.addEventListener('fullscreenchange',()=>requestAnimationFrame(()=>window.keel.fit()));
})();

// All workspace actions are local. Save identifiers and view preferences only.
(() => {
  const {state,byId,select,applyView,goTab,refresh,fit,startTour,flowOf}=window.keel;
  const data=window.KEEL;
  const $=s=>document.querySelector(s);
  const key='keel.saved.'+data.meta.name;
  const read=()=>JSON.parse(localStorage.getItem(key)||'[]').filter(item=>byId.has(item.id));
  const write=items=>localStorage.setItem(key,JSON.stringify(items));
  const el=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  };
  const btn=(text,fn,cls)=>{
    const node=el('button',text,cls);
    node.onclick=fn;
    return node;
  };
  const menu=el('div',null,'nodeMenu'),modal=el('dialog',null,'spaceDialog');
  menu.hidden=true;
  modal.setAttribute('aria-labelledby','spaceTitle');
  document.body.append(menu,modal);
  const active=()=>state.sel || (state.view==='map'&&state.tab==='routes'?$('.unitCard.primary')?.dataset.unit:null);
  function open(title){
    const heading=el('h2',title);heading.id='spaceTitle';
    const header=el('header');header.append(heading,btn('Close',()=>modal.close()));
    modal.replaceChildren(header);
    if(!modal.open)modal.showModal();
  }
  function inspect(id,view='map',dtab='overview',isolate=false){
    if(modal.open)modal.close();
    if(document.body.classList.contains('focus'))$('[data-tool=focus]').click();
    state.scope=null;
    goTab('explore');
    applyView(view);
    state.hiddenFloors.delete(byId.get(id).layer);
    state.isolate=isolate;
    select(id,{dtab,fly:!isolate,reveal:false});
    if(view==='map')window.keelAtlas.showFlow(id);
    else if(isolate){refresh();requestAnimationFrame(fit)}
  }
  function save(id){
    write([{id,view:state.view==='3d'?'3d':'map',isolate:state.isolate,dtab:state.sel===id?state.dtab:'overview'},...read().filter(v=>v.id!==id)].slice(0,30));
    hub();
  }
  function hub(){
    open('Workspace');
    const id=active();
    const actions=el('div',null,'quickActions');
    actions.append(btn('Compare features',()=>compare(id)),btn('Quick guide',()=>{modal.close();guide()}));
    if(id)actions.append(btn('Save this view',()=>save(id),'accent'));
    modal.append(actions,el('h3','Saved views'));
    const items=read();
    if(!items.length)modal.append(el('p','Open a feature or right-click a unit to save its dependency map on this browser.'));
    for(const v of items){
      const row=el('div',null,'savedRow');
      row.append(btn(v.view.toUpperCase()+' · '+byId.get(v.id).name,()=>inspect(v.id,v.view,v.dtab,v.isolate)),
        btn('Remove',()=>{write(items.filter(x=>x.id!==v.id));hub()}));
      modal.append(row);
    }
  }
  function compare(id){
    open('Compare features');
    modal.append(el('p','Each column shows the selected unit and its downstream dependencies. Shared units are counted once per column.'));
    const grid=el('div',null,'compareGrid');modal.append(grid);
    const choices=[...byId.values()].filter(n=>n.k==='endpoint'&&n.change!=='removed');
    if(!choices.length)choices.push(...[...byId.values()].filter(n=>n.k!=='test').slice(0,150));
    if(id&&!choices.some(n=>n.id===id))choices.unshift(byId.get(id));
    const first=byId.get(id)||choices[0];
    for(const [index,unit] of [first,choices.find(n=>n!==first)].entries()){
      if(!unit){grid.append(el('p','No other feature available.'));continue}
      const column=el('section'),pick=el('select'),details=el('div');
      pick.setAttribute('aria-label','Feature '+(index+1));
      for(const n of choices)pick.add(new Option(n.name,n.id,false,n===unit));
      pick.onchange=()=>{
        const root=byId.get(pick.value), ids=flowOf(root.id).down;
        const issues=(data.findings||[]).filter(f=>ids.has(f.cause)||ids.has(f.node));
        details.replaceChildren(el('h3',root.name),el('p',ids.size+' units · '+issues.length+' findings · '+(root.tests||0)+' linked tests'));
        for(const layer of [...new Set([...ids].map(i=>byId.get(i).layer))].sort()){
          const row=el('details');
          const nodes=[...ids].map(i=>byId.get(i)).filter(n=>n.layer===layer);
          row.append(el('summary',data.meta.layers[layer].name+' · '+nodes.length));
          for(const n of nodes)row.append(btn(n.name,()=>inspect(n.id)));
          details.append(row);
        }
        details.append(el('h3','Findings'));
        if(!issues.length)details.append(el('p','No findings from the supplied checks.'));
        for(const f of issues)details.append(btn(f.severity+' · '+f.title,()=>{
          modal.close();applyView('map');goTab('issues');window.keel.showIssue(f);
        }));
        details.append(btn('Open in 3D',()=>inspect(root.id,'3d','overview',true),'accent'));
      };
      pick.onchange();column.append(pick,details);grid.append(column);
    }
  }
  function popup(title,items,event){
    event.preventDefault();
    menu.replaceChildren(el('strong',title));
    for(const [name,fn] of items)menu.append(btn(name,()=>{menu.hidden=true;fn()}));
    menu.hidden=false;
    menu.style.left=Math.max(6,Math.min(event.clientX,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top=Math.max(6,Math.min(event.clientY,innerHeight-menu.offsetHeight-8))+'px';
    menu.querySelector('button')?.focus({preventScroll:true});
  }
  window.keelGroup=(title,event,enter)=>popup(title,[['Open group',enter],['Explore group in 3D',()=>{enter();applyView('3d')}]],event);
  window.keelMenu=(id,event)=>{
    const n=byId.get(id);
    if(!n||state.tour)return;
    const options=[['Inspect',()=>inspect(id)],['Isolate in 3D',()=>inspect(id,'3d','overview',true)],
      ['Walk through',()=>{inspect(id);startTour()}],['View tests',()=>inspect(id,'map','tests')]];
    const api=n.k==='endpoint'?n:[...flowOf(id).all].map(x=>byId.get(x)).find(x=>x.k==='endpoint');
    if(api)options.push([api===n?'Simulate load':'Simulate linked API · '+api.name,()=>inspect(api.id,'map','load')]);
    options.push(['Compare features',()=>compare(id)],['Save view',()=>save(id)]);
    popup(n.name,options,event);
  };
  document.addEventListener('contextmenu',e=>{
    const target=e.target.closest('[data-unit],[data-route],.row[data-id]');
    if(target)window.keelMenu(target.dataset.unit||target.dataset.route||target.dataset.id,e);
  });
  document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))menu.hidden=true});
  document.addEventListener('keydown',e=>{
    if(modal.open||!menu.hidden){
      e.stopImmediatePropagation();
      if(e.key==='Escape')menu.hidden=true;
    }
  },true);
  const launch=btn('',hub);
  launch.title='Workspace · saved views, comparison and guide';
  launch.setAttribute('aria-label','Workspace');
  launch.id='openSpace';
  launch.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M6 4h12v17l-6-4-6 4z"/></svg>';
  $('#tools').append(launch);
  // First run: three steps, each ticked off when the reader actually does it.
  const nodesById=new Map(data.nodes.map(n=>[n.id,n]));
  const suggested=()=>window.keelFlowRoute?.()||data.nodes.find(n=>n.kind==='endpoint');
  let coach=null,coachTimer=0;
  const progress=()=>Number(localStorage.getItem('keel.guideStep')||0);
  function guide(){
    coach?.remove();clearInterval(coachTimer);
    localStorage.setItem('keel.introSeen','1');
    if(progress()>=3)localStorage.setItem('keel.guideStep','0');
    const pick=suggested();
    coach=el('aside',null,'coach');coach.setAttribute('aria-label','Getting started');
    const isRequest=id=>['endpoint','missing_endpoint'].includes(nodesById.get(id)?.kind);
    const target=()=>isRequest(state.sel)?state.sel:window.keelFlowRoute?.()?.id||pick?.id;
    const steps=[
      ['Pick a request','Choose one thing a user does, like checkout or sign-in. Keel shows the code it runs.','Open a request',()=>{
        applyView('map');
        if(!$('[data-tab=routes]')){goTab('explore');if(pick)window.keel.select(pick.id);return}
        goTab('routes');
        setTimeout(()=>{const item=pick&&document.querySelector(`#list [data-route="${CSS.escape(pick.id)}"]`);item?item.click():advance(1)},150);
      }],
      ['Walk it','Follow the request one step at a time, from the screen down to the database.','Walk through',()=>{
        const id=target();if(!id)return;
        if(state.sel!==id)window.keel.select(id);
        window.keel.startTour();
      }],
      ['Open its issues','See what could go wrong along that path, and copy a fix prompt for your coding agent.','Show issues',()=>{
        const id=target();if(!id)return;
        const show=()=>window.keel.select(id,{dtab:'issues'});
        if(state.tour){$('#tour [data-t=stop]')?.click();setTimeout(show,350)}else show();
      }]
    ];
    const draw=()=>{
      const at=progress();
      if(at>=3){
        coach.innerHTML=`<header><b>You're set</b><button class="cx" aria-label="Close">✕</button></header><p>That's the loop: pick a request, walk it, fix what it finds. Press <kbd>?</kbd> any time for shortcuts.</p>`;
        coach.querySelector('.cx').onclick=closeCoach;clearInterval(coachTimer);setTimeout(closeCoach,6000);return;
      }
      coach.innerHTML=`<header><b>Get started · ${at+1} of 3</b><button class="cx" aria-label="Skip the guide">Skip</button></header>`+
        steps.map(([t,d,b],i)=>`<div class="cstep ${i<at?'done':i===at?'now':''}"><span class="cn">${i<at?'✓':i+1}</span><div><strong>${t}</strong>${i===at?`<p>${d}</p><button class="cgo" data-step="${i}">${b}${i===0&&pick?` <small>${pick.name}</small>`:''}</button>`:''}</div></div>`).join('');
      coach.querySelector('.cx').onclick=closeCoach;
      coach.querySelector('.cgo')?.addEventListener('click',()=>steps[at][3]());
    };
    const advance=n=>{if(progress()<n){localStorage.setItem('keel.guideStep',String(n));draw()}};
    $('#list').addEventListener('click',e=>{if(coach&&e.target.closest('[data-route]'))advance(1)});
    coachTimer=setInterval(()=>{
      const at=progress();
      if(at===0&&isRequest(state.sel))advance(1);
      else if(at===1&&state.tour)advance(2);
      else if(at===2&&!state.tour&&state.sel&&$('#right.open [data-sec=risk][open] .riskIssue[open]'))advance(3);
    },400);
    draw();document.body.append(coach);
  }
  function closeCoach(){clearInterval(coachTimer);coach?.remove();coach=null;localStorage.setItem('keel.introSeen','1')}
  window.keelGuide=guide;
  if(!localStorage.getItem('keel.introSeen')&&!location.hash&&!data.diff&&data.nodes.some(n=>n.kind==='endpoint'))setTimeout(guide,900);
})();
