// Map view: a canvas you zoom, pan and click into, from the whole system down to one function's flow.
// It never draws more than one level at a time (at most about 80 boxes), so it stays smooth on any size of codebase.
(() => {
  const G = window.KEEL;
  if (!G) return;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const FLOORS = G.meta.layers.map(l=>l.name||l);
  // colours come from the design tokens in workspace.css, re-read when the theme changes
  const tok = (n) => getComputedStyle(document.body).getPropertyValue(n).trim();
  const T = {};
  const FC = [], SEV = [];
  function readTokens() {
    for (const [k, v] of Object.entries({ text: "--text", text2: "--text-2", text3: "--text-3", card: "--card", s3: "--surface-3",
      border: "--border", strong: "--border-strong", accent: "--accent", soft: "--accent-soft", warn: "--warn", bad: "--bad", bg: "--bg" })) T[k] = tok(v);
    FC.splice(0, 6, ...[1, 2, 3, 4, 5, 6].map((i) => tok("--f" + i)));
    SEV.splice(0, 4, "", tok("--sev-low"), tok("--sev-medium"), tok("--sev-high"));
    T.light = document.body.classList.contains("theme");
  }
  readTokens();
  new MutationObserver(() => { if (document.body.classList.contains("theme") !== T.light) { readTokens(); draw(); } }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  const SEVR = { low: 1, medium: 2, high: 3 };
  const EC = { http: "#7dffa8", calls: "#8fb8a8", renders: "#a9ead0", handles: "#7dffa8", depends: "#5c7a6e", reads: "#e1e8a8",
    writes: "#ff8a1f", enqueues: "#ffc23d", runs: "#ffc23d", external: "#e8f0ea", tests: "#c6ff8a" };
  const TAG = { page: "SCREEN", component: "Component", hook: "Hook", endpoint: "API", missing_endpoint: "MISSING", handler: "HANDLER", service: "SERVICE",
    function: "Function", method: "Method", class: "CLASS", table: "TABLE", external: "OUTSIDE", job: "JOB", test: "TEST", queue: "QUEUE" };
  const MAX_ITEMS = G.nodes.length>3000?36:64;             // boxes drawn at one level; bigger folders are split into named ranges
  const FLOW_DOWN = 160, FLOW_UP = 60;

  // ------------------------------------------------------------ data
  const units = new Map(G.nodes.map((n) => [n.id, n]));
  const floorOf = (n) => Math.min(5, Math.max(0, n.layer ?? 3));
  const worstOf = new Map(), issuesOf = new Map();
  for (const f of G.findings || []) {
    issuesOf.set(f.node, (issuesOf.get(f.node) || 0) + 1);
    if ((SEVR[f.severity] || 0) > (worstOf.get(f.node) || 0)) worstOf.set(f.node, SEVR[f.severity] || 0);
  }
  const changed = new Set(G.diff?.changed || []);
  const impacted = new Set(G.diff?.impacted || []);  // not changed, but runs changed code (callers, screens, tests)
  const out = new Map(), inc = new Map();
  for (const e of G.edges) {
    if (!units.has(e.source) || !units.has(e.target) || e.source === e.target) continue;
    (out.get(e.source) || out.set(e.source, []).get(e.source)).push(e);
    (inc.get(e.target) || inc.set(e.target, []).get(e.target)).push(e);
  }

  // ------------------------------------------------------------ the two trees (lenses)
  let gid = 0;
  const group = (name, parent, kind = "folder") => {
    const g = { gid: gid++, name, parent, kind, kids: [], units: [], count: 0, floors: [0, 0, 0, 0, 0, 0], issues: 0, worst: 0, changed: 0, eps: 0, untested: 0 };
    if (parent) parent.kids.push(g);
    return g;
  };
  function dirIn(base, parts, index) {
    let g = base, key = String(base.gid);
    for (const s of parts) {
      key += "/" + s;
      let d = index.get(key);
      if (!d) { d = group(s, g); index.set(key, d); }
      g = d;
    }
    return g;
  }
  // a folder holding one folder and nothing else reads as one: "web-server/modules"
  function compress(g) {
    for (const k of g.kids) compress(k);
    if (g.kind !== "folder") return;
    while (g.kids.length === 1 && !g.units.length && g.kids[0].kind === "folder") {
      const k = g.kids[0];
      g.name += "/" + k.name; g.kids = k.kids; g.units = k.units;
      for (const c of g.kids) c.parent = g;
    }
  }
  // too many boxes at one level: split them into ranges by name, like an index
  function bucket(g) {
    for (const k of g.kids) bucket(k);
    const items = [...g.kids.map((k) => ({ g: k, name: k.name })), ...g.units.map((u) => ({ u, name: u.name }))];
    if (items.length <= MAX_ITEMS) return;
    items.sort((a, b) => a.name.localeCompare(b.name));
    const size = Math.ceil(items.length / Math.min(MAX_ITEMS, Math.ceil(items.length / Math.min(32,MAX_ITEMS))));
    g.kids = []; g.units = [];
    for (let i = 0; i < items.length; i += size) {
      const part = items.slice(i, i + size);
      const b = group(`${short(part[0].name)} … ${short(part[part.length - 1].name)}`, g, "range");
      for (const it of part) { if (it.g) { it.g.parent = b; b.kids.push(it.g); } else b.units.push(it.u); }
    }
    bucket(g);
  }
  const short = (s) => (s.length > 18 ? s.slice(0, 17) + "…" : s);
  function total(g, home) {
    g.count = 0; g.floors = [0, 0, 0, 0, 0, 0]; g.issues = 0; g.worst = 0; g.changed = 0; g.impacted = 0; g.eps = 0; g.untested = 0;
    for (const k of g.kids) {
      k.depth = (g.depth || 0) + 1;
      total(k, home);
      g.count += k.count; g.issues += k.issues; g.changed += k.changed; g.impacted += k.impacted; g.eps += k.eps; g.untested += k.untested; g.worst = Math.max(g.worst, k.worst);
      k.floors.forEach((c, i) => (g.floors[i] += c));
    }
    for (const u of g.units) {
      home.set(u.id, g);
      g.count++; g.floors[floorOf(u)]++;
      g.issues += issuesOf.get(u.id) || 0; g.worst = Math.max(g.worst, worstOf.get(u.id) || 0);
      if (changed.has(u.id)) g.changed++; else if (impacted.has(u.id)) g.impacted++;
      if (u.kind === "endpoint") { g.eps++; if (!u.tests) g.untested++; }
    }
    g.floor = g.kind === "tests" ? 5 : g.floors.slice(0, 5).indexOf(Math.max(...g.floors.slice(0, 5)));
    if (g.count && g.floors[5] === g.count) g.floor = 5;
  }
  function finish(root) {
    compress(root);
    bucket(root);
    root.depth = 0;
    const home = new Map();
    total(root, home);
    return { root, home };
  }
  function buildFolders() {
    const root = group(G.meta?.name || "system", null, "root");
    const idx = new Map();
    const data = group("Database", root, "data"), outside = group("Outside services", root, "outside");
    const tests = group("Tests", root, "tests"), missing = group("Calls with no endpoint", root, "missing");
    const files = new Map();
    for (const n of G.nodes) {
      const parts = (n.file || "").split("/").filter(Boolean);
      if (n.kind === "external") outside.units.push(n);
      else if (n.kind === "table") data.units.push(n);
      else if (n.kind === "missing_endpoint") missing.units.push(n);
      else {
        const base = n.kind === "test" ? tests : root;
        if (!parts.length) { base.units.push(n); continue; }
        const key = base.gid + ":" + n.file;
        let f = files.get(key);
        if (!f) { f = group(parts[parts.length - 1], dirIn(base, parts.slice(0, -1), idx), "file"); f.path = n.file; files.set(key, f); }
        f.units.push(n);
      }
    }
    for (const g of [data, outside, tests, missing]) if (!g.units.length && !g.kids.length) root.kids.splice(root.kids.indexOf(g), 1);
    return finish(root);
  }
  function buildApi() {
    const root = group("API features", null, "root");
    const idx = new Map();
    const eps = G.nodes.filter((n) => n.kind === "endpoint" || n.kind === "missing_endpoint");
    const servers = new Set(eps.map((n) => n.servers?.[0] || ""));
    for (const n of eps) {
      const segs = (n.path || n.name.split(" ").pop() || "").split("/")
        .filter((s) => s && !/^(api|v\d+)$/i.test(s) && !s.startsWith(":") && !s.startsWith("{") && !s.startsWith("$"));
      const base = servers.size > 1 ? dirIn(root, [n.servers?.[0] || "other"], idx) : root;
      dirIn(base, segs.slice(0, 2), idx).units.push(n);
    }
    return finish(root);
  }
  function buildServices(){
    const root=group("Service groups",null,"root"),idx=new Map();
    for(const n of G.nodes){
      const file=(n.file||"").split("/");
      const pkg=["packages","apps","services"].includes(file[0])?file[1]:file[0];
      const service=n.servers?.[0]||n.server||n.app||pkg||FLOORS[floorOf(n)];
      const owner=dirIn(root,[service,FLOORS[floorOf(n)]],idx);
      dirIn(owner,file.slice(-2,-1),idx).units.push(n);
    }
    return finish(root);
  }
  const LENS = { folders: null, api: null, services:null };
  const lens = (k) => (LENS[k] ??= k==="services"?buildServices():k === "api" ? buildApi() : buildFolders());

  // ------------------------------------------------------------ one level: items, links between them, links leaving it
  function eachUnit(g, f) { for (const u of g.units) f(u); for (const k of g.kids) eachUnit(k, f); }
  function flowOf(id) {
    const keep = new Map([[id, 0]]);
    const down = ["handles", "calls", "depends", "reads", "writes", "external", "enqueues", "runs", "http", "renders"];
    let q = [id];
    while (q.length && keep.size < FLOW_DOWN) {
      const nx = [];
      for (const s of q) for (const e of out.get(s) || []) {
        if (!down.includes(e.kind) || keep.has(e.target) || keep.size >= FLOW_DOWN) continue;
        keep.set(e.target, keep.get(s) + 1); nx.push(e.target);
      }
      q = nx;
    }
    let up = 0;
    q = [id];
    for (let d = 0; d < 4 && q.length; d++) {
      const nx = [];
      for (const t of q) for (const e of inc.get(t) || []) {
        if (e.kind === "tests" || keep.has(e.source) || up >= FLOW_UP) continue;
        keep.set(e.source, -(d + 1)); nx.push(e.source); up++;
      }
      q = nx;
    }
    return keep;
  }
  const cache = new Map();
  function level(view) {
    const key = view.flow ? "f:" + view.flow : view.lens + ":" + view.g.gid + ":" + S.tests + ":" + S.prOnly;
    if (cache.has(key)){
      const level=cache.get(key);
      return Object.assign(level,place(level.items,level.ghosts,view));
    }
    let items, index = new Map();
    if (view.flow) {
      const set = flowOf(view.flow);
      items = [...set.keys()].map((id) => ({ u: units.get(id), step: set.get(id) }))
        .filter((it) => S.tests || it.u.kind !== "test" || it.u.id === view.flow);
      items.forEach((it, i) => index.set(it.u.id, i));
    } else {
      const g = view.g;
      items = [...g.kids.filter((k) => S.tests || k.kind !== "tests").map((k) => ({ g: k })), ...g.units.map((u) => ({ u }))];
      const included = id => !S.prOnly || changed.has(id) || impacted.has(id);
      if (S.prOnly) items = items.filter(it => it.g ? it.g.changed || it.g.impacted : included(it.u.id));
      items.forEach((it, i) => {
        if (it.g) eachUnit(it.g, u => { if (included(u.id)) index.set(u.id, i); });
        else index.set(it.u.id, i);
      });
    }
    // links between boxes, and links that leave this level
    const pairs = new Map(), ghosts = new Map();
    const anc = new Set();
    if (!view.flow) for (let a = view.g; a; a = a.parent) anc.add(a);
    const { home } = lens(view.lens);
    const ghostOf = (id) => {
      if (S.prOnly && !changed.has(id) && !impacted.has(id)) return null;
      let h = home.get(id);
      if (!h) return null;
      while (h.parent && !anc.has(h.parent)) h = h.parent;
      return anc.has(h) ? null : h;
    };
    for (const [id, i] of index) {
      for (const e of out.get(id) || []) {
        if (e.kind === "tests" && !S.tests) continue;
        const j = index.get(e.target);
        if (j === undefined) {
          if (view.flow) continue;
          const h = ghostOf(e.target);
          if (!h) continue;
          const gh = ghosts.get(h.gid) || ghosts.set(h.gid, { g: h, out: 0, in: 0 }).get(h.gid);
          gh.out++;
          continue;
        }
        if (i === j) continue;
        const k = i * 100000 + j;
        const p = pairs.get(k) || pairs.set(k, { a: i, b: j, n: 0, kinds: {} }).get(k);
        p.n++; p.kinds[e.kind] = (p.kinds[e.kind] || 0) + 1;
      }
      if (!view.flow) for (const e of inc.get(id) || []) {
        if (index.has(e.source) || (e.kind === "tests" && !S.tests)) continue;
        const h = ghostOf(e.source);
        if (!h) continue;
        (ghosts.get(h.gid) || ghosts.set(h.gid, { g: h, out: 0, in: 0 }).get(h.gid)).in++;
      }
    }
    const links = [...pairs.values()].sort((a, b) => b.n - a.n).slice(0, 700)
      .map((p) => ({ ...p, kind: Object.entries(p.kinds).sort((a, b) => b[1] - a[1])[0][0] }));
    const gh = [...ghosts.values()].sort((a, b) => b.out + b.in - a.out - a.in).slice(0, 10);
    const L = { items, links, ghosts: gh, ...place(items, gh, view) };
    cache.set(key, L);
    return L;
  }

  // ------------------------------------------------------------ layout: boxes in floor rows, screens on top, data at the bottom
  let LABEL_W = 150;  // the floor names' column; narrow on a phone
  const GAP = 16, ROW_GAP = 46, W = 1500;  // W: where a row wraps
  function place(items, ghosts, view) {
    LABEL_W = cv && vw() < 520 ? 24 : 150;
    for (const it of items) {
      if (it.g) {
        const c = it.g.count;
        it.w = Math.max(220,Math.min(380,Math.ceil(it.g.name.length*8.6+96)),Math.round(214+Math.min(120,Math.sqrt(c)*5))); it.h = 88;
        it.floor = it.g.floor;
      } else { it.w = Math.min(420,Math.max(230,(it.u.kind==="endpoint"?(it.u.path||"").length:it.u.name.length)*8+80)); it.h = 66; it.floor = floorOf(it.u); }
    }
    const area = items.reduce((a, it) => a + (it.w + GAP) * (it.h + GAP), 0);
    const aspect = cv ? Math.max(1, vw() / Math.max(1, vh())) : 1.5;
    // Try candidate row widths and maximise the fitted text scale.
    let wrapAt=LABEL_W+520, best=-1;
    const rowsByLayer=Array.from({length:6},(_,f)=>items.filter(it=>it.floor===f));
    for(let width=360;width<=Math.max(W,Math.sqrt(area*aspect)*1.5);width+=40){
      let height=40, used=0;
      for(const row of rowsByLayer){
        if(!row.length)continue;
        let x=0,h=0;
        for(const it of row){
          if(x&&x+it.w>width){height+=h+GAP;x=h=0}
          used=Math.max(used,x+it.w);
          x+=it.w+GAP;h=Math.max(h,it.h);
        }
        height+=h+ROW_GAP;
      }
      const score=Math.min(vw()/(used+LABEL_W+(ghosts.length?320:16)),vh()/Math.max(height,ghosts.length*68+40));
      if(score>best){best=score;wrapAt=LABEL_W+width}
    }
    const rows = [];
    let y = 0, maxX = LABEL_W + 200;
    for (let f = 0; f < 6; f++) {
      const row = items.filter((it) => it.floor === f);
      if (!row.length) continue;
      if (view.flow) row.sort((a, b) => a.step - b.step || a.u.name.localeCompare(b.u.name));
      else row.sort((a, b) => (b.g?.count || 0) - (a.g?.count || 0) || (a.g?.name || a.u.name).localeCompare(b.g?.name || b.u.name));
      let x = LABEL_W, rowH = 0, top = y;
      for (const it of row) {
        if (x + it.w > wrapAt && x > LABEL_W) { x = LABEL_W; y += rowH + GAP; rowH = 0; }
        it.x = x; it.y = y; x += it.w + GAP; rowH = Math.max(rowH, it.h);
      }
      y += rowH;
      rows.push({ f, top: top - 14, bottom: y + 14, n: row.length });
      maxX = Math.max(maxX, ...row.map((it) => it.x + it.w));
      y += ROW_GAP;
    }
    // Centre shorter rows so their connections stay near the main column.
    const lines=new Map();
    for(const it of items){
      if(!lines.has(it.y))lines.set(it.y,[]);
      lines.get(it.y).push(it);
    }
    for(const line of lines.values()){
      const dx=(maxX-Math.max(...line.map(it=>it.x+it.w)))/2;
      for(const item of line)item.x+=dx;
    }
    const right = maxX + 16;
    for (const r of rows) r.right = right;
    let gy = 0;
    for (const gh of ghosts) { gh.x = right + 60; gh.y = gy; gh.w = 240; gh.h = 56; gy += 68; }
    return { rows, ghostX: right + 60, box: { x: 0, y: -40, w: ghosts.length ? right + 320 : right, h: Math.max(y, gy) + 40 } };
  }

  // ------------------------------------------------------------ state, camera, drawing
  const S = {
    lens: localStorage.getItem("keel.mapLens") || "folders", tests: false, stack: [], view: null, L: null,
    cam: { x: 0, y: 0, k: 1 }, anim: null, alpha: 1, hover: null, pulse: null, mounted: false, pr: !!G.diff,
  };
  let cv, ctx, wrap, dpr = 1;
  let frameWidth, frameHeight, queued = 0;
  const vw = () => frameWidth || cv.clientWidth, vh = () => frameHeight || cv.clientHeight;
  const toScreen = (x, y) => [(x - S.cam.x) * S.cam.k + vw() / 2, (y - S.cam.y) * S.cam.k + vh() / 2];
  const toWorld = (sx, sy) => [(sx - vw() / 2) / S.cam.k + S.cam.x, (sy - vh() / 2) / S.cam.k + S.cam.y];
  const fitCam = (b, pad = 1.08) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, k: Math.max(.001,Math.min(vw() / (b.w * pad), vh() / (b.h * pad), 1.55)) });
  // Coalesce input events. An idle map has no frame callbacks.
  function draw() {
    if (!queued && S.mounted && document.body.dataset.view === "map") queued = requestAnimationFrame(frame);
  }

  let future=[];
  function open(view, { from, traversing=false } = {}) {
    if(!traversing)future=[];
    S.view = view; S.L = level(view);
    syncHistory();
    const fit = fitCam(S.L.box);
    if(from && from.k>.01){S.cam={...from};animate(fit,310)}
    else {S.cam={...fit,k:fit.k*.94};animate(fit,215)}
    S.alpha = document.body.classList.contains("motion")?1:0; S.fade = performance.now();
    S.hover = null; S.edge=null;
    syncScope(); renderBar(); draw(); a11yList();
  }
  // The canvas has no elements, so the same boxes are listed as buttons: Tab or the arrow keys move
  // between them (the box lights up on the map), Enter opens it, Escape goes back up a level.
  function a11yList() {
    const list = $("#atlas-list"); if (!list || !S.L) return;
    const say = (it) => it.g && it.out !== undefined ? `${it.g.name}: outside this part, ${it.out} links out, ${it.in} in`
      : it.g ? `${it.g.name}: ${it.g.count} units${it.g.eps ? `, ${it.g.eps} API endpoints, ${it.g.untested} untested` : ""}${it.g.issues ? `, ${it.g.issues} issues` : ""}. Enter to go inside`
      : `${TAG[it.u.kind] || it.u.kind} ${it.u.name}${issuesOf.get(it.u.id) ? `, ${issuesOf.get(it.u.id)} issues` : ""}. Enter for details`;
    const all = [...S.L.items, ...S.L.ghosts], had = list.contains(document.activeElement);
    list.replaceChildren(...all.map((it, i) => {
      const b = document.createElement("button");
      b.textContent = say(it); b.dataset.i = i; b.tabIndex = i ? -1 : 0;
      b.onfocus = () => { S.hover = it; list.classList.add("kbd"); draw(); };
      b.onblur = () => { if (S.hover === it) { S.hover = null; draw(); } list.classList.remove("kbd"); };
      b.onclick = () => { if (it.out !== undefined) goTo(it.g); else if (it.g) enter(it); else window.keel?.select(it.u.id, { keepTrail: false }); };
      b.onkeydown = (e) => {
        const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!d) return;
        e.preventDefault(); e.stopPropagation();
        const next = list.children[(i + d + all.length) % all.length]; b.tabIndex = -1; next.tabIndex = 0; next.focus();
      };
      return b;
    }));
    list.setAttribute("aria-label", `Map: ${[...S.stack, S.view].map((v) => v.flow ? "Flow · " + (units.get(v.flow)?.name || "?") : v.g.name).join(" › ")} · ${all.length} items`);
    if (had) list.firstChild?.focus();  // keep the keyboard in the map after going in or up a level
  }
  function enter(it) {
    if (S.anim) return;
    const r = { x: it.x, y: it.y, w: it.w, h: it.h };
    const target = fitCam(r, 1.15);
    const next = it.g ? { lens: S.lens, g: it.g } : { lens: S.lens, flow: it.u.id };
    animate(target, 300, () => { S.stack.push(S.view); open(next); });
  }
  function up(to) {
    if (!S.stack.length) return;
    S.anim = null;  // going back always wins over a zoom still in progress
    const from = S.view;
    const path=S.stack.splice(to??S.stack.length-1);
    const prev=path.shift();
    future=[...path,from,...future];
    S.view = prev; S.L = level(prev);
    // start zoomed into the box we came out of, then pull back
    const it = S.L.items.find((i) => (from.g && i.g === from.g) || (from.flow && i.u?.id === from.flow));
    open(prev, { traversing:true, from: it ? fitCam(it, 1.15) : null });
  }
  function animate(to, ms, done) {
    if(document.body.classList.contains("motion")){S.anim=null;S.cam=to;done?.();draw();return}
    const from = { ...S.cam }, t0 = performance.now();
    S.anim = { step(t) {
      const p = Math.min(1, (t - t0) / ms), e = p < .5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
      S.cam = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k * (to.k / from.k) ** e };
      if (p >= 1) { S.anim = null; done?.(); }
    } };
    // when the page gets no animation frames (a background tab), still land on the target, so later
    // clicks are not ignored behind an animation that never ends
    const mine = S.anim;
    setTimeout(() => { if (S.anim === mine) { S.anim = null; S.cam = { ...to }; done?.(); draw(); } }, ms + 120);
    draw();
  }

  // The same line icons as the Flows cards, drawn on the canvas.
  const ICONS = Object.fromEntries(Object.entries({
    screen: "M3 4h18v13H3zM8 21h8m-4 0v-4", api: "M8 8l-5 4 5 4m8-8 5 4-5 4M14 4l-4 16",
    routes: "M5 5h3a4 4 0 0 1 4 4v6a4 4 0 0 0 4 4h3M12 12l7-7M15 5h4v4M3 3h4v4H3z", server: "M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1",
    data: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0", tests: "M8 3h8M10 3v7L4 20h16l-6-10V3M8 14h8",
    folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", file: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6m-6 4h6",
    outside: "M7 17 17 7M9 7h8v8M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0", missing: "M12 8v5m0 3v.5M10.3 3.9 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  }).map(([k, d]) => [k, typeof Path2D === "function" ? new Path2D(d) : null]));
  const FLOOR_ICON = ["screen", "api", "routes", "server", "data", "tests"];
  function iconFor(it) {
    if (it.g) return it.g.kind === "file" ? "file" : it.g.kind === "outside" ? "outside" : it.g.kind === "data" ? "data" : "folder";
    const k = it.u.kind;
    return k === "missing_endpoint" ? "missing" : k === "external" ? "outside" : k === "table" ? "data" : k === "test" ? "tests" : FLOOR_ICON[it.floor];
  }
  function glyph(name, x, y, size, color) {
    const p = ICONS[name]; if (!p) return;
    ctx.save(); ctx.translate(x, y); ctx.scale(size / 24, size / 24);
    ctx.strokeStyle = color; ctx.lineWidth = 1.7; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.stroke(p); ctx.restore();
  }
  const mix = (hex, a) => hex + Math.round(a * 255).toString(16).padStart(2, "0");
  function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); }
  function text(s, x, y, px, color, weight = 400, maxW) {
    if (px < 6.5) return;
    ctx.font = `${weight} ${px}px system-ui`;
    ctx.fillStyle = color;
    // a list of stats ("214 units · 11 issues · …") loses whole items from the end, never half a word
    if (maxW && s.includes(" · ")) {
      const parts = s.split(" · ");
      while (parts.length > 1 && ctx.measureText(parts.join(" · ")).width > maxW) parts.pop();
      s = parts.join(" · ");
    }
    if (maxW && ctx.measureText(s).width > maxW) {
      let lo = 0, hi = s.length;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; ctx.measureText(s.slice(0, m) + "…").width <= maxW ? (lo = m) : (hi = m - 1); }
      const tail=Math.floor(lo*.48);
      s = s.slice(0,lo-tail) + "…" + (tail?s.slice(-tail):"");
    }
    if(maxW)ctx.fillText(s,x,y,Math.max(1,maxW));else ctx.fillText(s,x,y);
  }
  function frame(t) {
    queued = 0;
    if (!S.mounted || document.body.dataset.view !== "map" || !cv.clientWidth) return;
    const w = frameWidth = cv.clientWidth, h = frameHeight = cv.clientHeight;
    if (S.anim) S.anim.step(t);
    const reduced = document.body.classList.contains("motion");
    if (S.alpha < 1) S.alpha = reduced ? 1 : Math.max(0, Math.min(1, (t - S.fade) / 220));
    if (S.pulse && (reduced || t - S.pulse.t >= 1600)) S.pulse = null;
    if (S.anim || S.alpha < 1 || S.pulse) draw();
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { items, links, ghosts, rows } = S.L;
    const k = S.cam.k;
    ctx.globalAlpha = S.alpha;
    const visible = (x, y, ww, hh) => { const [a, b] = toScreen(x, y); return a < w && b < h && a + ww * k > 0 && b + hh * k > 0; };

    // floor bands
    for (const r of rows) {
      const [x0, y0] = toScreen(0, r.top), [x1, y1] = toScreen(r.right, r.bottom);
      rr(x0, y0, x1 - x0, y1 - y0, 16 * k); ctx.fillStyle = mix(FC[r.f], T.light ? .05 : .04); ctx.fill();
      ctx.fillStyle = FC[r.f]; rr(x0, y0 + 14 * k, 3 * k, Math.min(y1 - y0 - 28 * k, 44 * k), 2 * k); ctx.fill();
      if (LABEL_W > 100) {  // on a phone the cards' own labels name the floor
        text(`${r.f + 1} · ${FLOORS[r.f].toUpperCase()}`, x0 + 14 * k, y0 + 30 * k, 11.5 * k, FC[r.f], 700, (LABEL_W - 20) * k);
        text(`${r.n} ${r.n===1?"item":"items"}`, x0 + 14 * k, y0 + 48 * k, 12 * k, T.text3);
      }
    }
    // links: curved, thicker when more calls go that way; the hovered box keeps its links bright
    const hi = S.hover;
    const nearby=new Set([hi]);
    S.strokes=[];
    for (const l of links) {
      const a = items[l.a], b = items[l.b];
      const on = hi && (hi === a || hi === b);
      if(on){nearby.add(a);nearby.add(b)}
      const [ax, ay] = toScreen(a.x + a.w / 2, a.y + (b.y > a.y ? a.h : b.y < a.y ? 0 : a.h / 2));
      const [bx, by] = toScreen(b.x + b.w / 2, b.y + (b.y > a.y ? 0 : b.y < a.y ? b.h : b.h / 2));
      if (Math.max(ax, bx) < 0 || Math.min(ax, bx) > w || Math.max(ay, by) < 0 || Math.min(ay, by) > h) continue;
      ctx.strokeStyle = FC[a.floor] || T.strong;
      ctx.globalAlpha = S.alpha * (hi ? (on ? .95 : .05) : links.length > 40 ? .22 : .55);
      ctx.lineWidth = Math.max(.8, Math.min(3, (1 + Math.log2(l.n) * .45) * Math.sqrt(k)));
      const dy = (by - ay) * .5 || 40 * k;
      const curve=new Path2D();curve.moveTo(ax,ay);curve.bezierCurveTo(ax,ay+dy,bx,by-dy,bx,by);
      ctx.stroke(curve);
      S.strokes.push({curve,l,a,b,left:Math.min(ax,bx)-6,right:Math.max(ax,bx)+6,
        top:Math.min(ay,by,ay+dy,by-dy)-6,bottom:Math.max(ay,by,ay+dy,by-dy)+6});
      // a dot where the call leaves and where it lands, as on the Flows cards
      if (k > .3 && (on || !hi)) {
        const r = Math.max(2, Math.min(4, 3 * Math.sqrt(k)));
        ctx.fillStyle = ctx.strokeStyle;
        for (const [px, py] of [[ax, ay], [bx, by]]) { ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill(); }
      }
    }
    ctx.globalAlpha = S.alpha;
    // ghosts: places outside this level that it talks to
    if (ghosts.length) {
      const [gx, gy] = toScreen(S.L.ghostX, -16);
      text("TALKS TO, OUTSIDE THIS LEVEL", gx, gy, 12 * k, T.text3, 600);
    }
    for (const gh of ghosts) {
      if (!visible(gh.x, gh.y, gh.w, gh.h)) continue;
      const [x, y] = toScreen(gh.x, gh.y);
      const gc = FC[gh.g.floor] || T.strong;
      rr(x, y, gh.w * k, gh.h * k, 11 * k);
      ctx.fillStyle = hi === gh ? T.soft : T.card; ctx.fill();
      ctx.setLineDash([4 * k, 3 * k]); ctx.strokeStyle = mix(gc, .5); ctx.stroke(); ctx.setLineDash([]);
      if (k > .45) { rr(x + 10 * k, y + 11 * k, 34 * k, 34 * k, 9 * k); ctx.fillStyle = mix(gc, .12); ctx.fill(); glyph("outside", x + 18 * k, y + 19 * k, 18 * k, gc); }
      const gx0 = x + (k > .45 ? 54 : 12) * k;
      text(gh.g.name, gx0, y + 25 * k, 13.5 * k, T.text, 600, (gh.w - 66) * k);
      text(`${gh.out ? gh.out + " calls out" : ""}${gh.out && gh.in ? " · " : ""}${gh.in ? gh.in + " calls in" : ""}`, gx0, y + 42 * k, 11.5 * k, T.text3);
    }
    // boxes
    for (const it of items) {
      if (!visible(it.x, it.y, it.w, it.h)) continue;
      const [x, y] = toScreen(it.x, it.y), bw = it.w * k, bh = it.h * k;
      const isHi = hi === it, focus = S.view.flow && it.u?.id === S.view.flow;
      const pulse = S.pulse && it.u?.id === S.pulse.id ? Math.max(0, 1 - (performance.now() - S.pulse.t) / 1600) : 0;
      const sev = it.g ? it.g.worst : worstOf.get(it.u.id) || 0;
      // PR view: changed parts in amber, parts that run changed code outlined, the rest faded
      const ch = it.g ? it.g.changed : changed.has(it.u.id) ? 1 : 0, im = it.g ? it.g.impacted : impacted.has(it.u.id) ? 1 : 0;
      const prFade = S.pr && !ch && !im;
      ctx.globalAlpha = S.alpha * (hi&&!nearby.has(it)&&hi.out===undefined ? .28 : prFade ? .25 : 1);
      const fc = FC[it.floor] || T.strong;
      rr(x, y, bw, bh, 11 * k);
      const grad = ctx.createLinearGradient(x, y, x + bw, y + bh);
      grad.addColorStop(0, focus ? T.soft : mix(fc, isHi ? .13 : T.light ? .05 : .065)); grad.addColorStop(.55, T.card);
      ctx.fillStyle = grad; ctx.fill();
      ctx.lineWidth = focus || isHi ? 1.6 : 1;
      ctx.strokeStyle = pulse ? `rgba(125,255,168,${.4 + pulse * .6})` : focus ? T.accent : mix(fc, isHi ? 1 : .38);
      ctx.stroke();
      if (S.pr && (ch || im)) { rr(x, y, bw, bh, 11 * k); ctx.lineWidth = ch ? 2.5 : 1.5; ctx.strokeStyle = ch ? T.warn : T.warn + "80"; ctx.setLineDash(ch ? [] : [5, 4]); ctx.stroke(); ctx.setLineDash([]); }
      if (pulse) { rr(x - 6 * pulse * k, y - 6 * pulse * k, bw + 12 * pulse * k, bh + 12 * pulse * k, 13 * k); ctx.strokeStyle = `rgba(125,255,168,${pulse * .5})`; ctx.stroke(); }
      if (sev) { ctx.fillStyle = SEV[sev]; rr(x + 1, y + 10 * k, 3 * k, bh - 20 * k, 2 * k); ctx.fill(); }
      if (bw < 38) continue;
      // icon tile, then a coloured type label over the name; more appears as you zoom in
      const tile = 34 * k, tx = x + 12 * k, ty = it.g ? y + 14 * k : y + (bh - tile) / 2, big = k > .45;
      if (big) {
        rr(tx, ty, tile, tile, 9 * k); ctx.fillStyle = mix(fc, T.light ? .12 : .13); ctx.fill();
        glyph(iconFor(it), tx + 8 * k, ty + 8 * k, 18 * k, fc);
      }
      const lx = big ? tx + tile + 11 * k : x + 12 * k, lw = x + bw - lx - 12 * k;
      if (it.g) {
        const g = it.g;
        const kind = g.kind === "file" ? "File" : g.kind === "outside" ? "Outside" : g.kind === "data" ? "Data" : S.lens === "api" && !S.view.flow ? "Feature" : FLOORS[it.floor] || "Folder";
        text(kind.toUpperCase(), lx, y + 26 * k, 11 * k, fc, 700, lw);
        text(g.name, lx, y + 45 * k, Math.max(10, 15 * k), T.text, 600, lw);
        const parts = [`${fmt(g.count)} ${g.count===1?"unit":"units"}`, g.eps ? `${fmt(g.eps)} API` : "", g.issues ? `${fmt(g.issues)} issues` : "", g.changed ? `Δ ${g.changed} changed` : "", S.pr && g.impacted ? `${g.impacted} affected` : ""].filter(Boolean);
        if (k > .64) text(parts.join(" · "), x + 12 * k, y + 68 * k, 12 * k, T.text3, 400, bw - 24 * k);
        // floor mix: what this part of the code is made of
        let fx = x + 12 * k; const fw = bw - 24 * k, fy = y + bh - 10 * k;
        for (let f = 0; f < 6; f++) {
          if (!g.floors[f]) continue;
          const sw = fw * g.floors[f] / g.count;
          ctx.fillStyle = FC[f]; ctx.fillRect(fx, fy, Math.max(1, sw - 1), 3 * k); fx += sw;
        }
        if (k > .9 && g.untested && g.eps) {  // a small badge, not a sentence: hover the box for the full count
          const label = `${g.untested} untested`; ctx.font = `600 ${10 * k}px system-ui`;
          const pw = ctx.measureText(label).width + 12 * k, ph = 16 * k, px = x + bw - pw - 10 * k, py = y + 10 * k;
          rr(px, py, pw, ph, ph / 2); ctx.fillStyle = mix(T.warn, .14); ctx.fill();
          ctx.strokeStyle = mix(T.warn, .45); ctx.lineWidth = 1; ctx.stroke();
          text(label, px + 6 * k, py + 11.5 * k, 10 * k, T.warn, 600);
        }
      } else {
        const u = it.u;
        text(u.method || TAG[u.kind] || u.kind.toUpperCase(), lx, y + bh / 2 - 4 * k, 11 * k, fc, 700, lw * .6);
        text(u.kind === "endpoint" ? u.path || u.name : u.name, lx, y + bh / 2 + 14 * k, Math.max(10, 14 * k), T.text, 560, lw);
        const n = issuesOf.get(u.id);
        if (k > 1.25 && u.file) text(u.file.split("/").pop() + (u.line ? ":" + u.line : ""), lx, y + bh / 2 + 30 * k, 10.5 * k, T.text3, 400, lw);
        if (n && k > .7) text(`⚠ ${n}`, x + bw - 34 * k, y + (ch || im ? 39 : 20) * k, 11 * k, SEV[sev] || T.text3, 600);
        if (changed.has(u.id)) text(`Δ ${u.change || "changed"}`, x + bw - 92 * k, y + 20 * k, 10.5 * k, T.warn, 700);
        else if (S.pr && impacted.has(u.id)) text("affected", x + bw - 78 * k, y + 20 * k, 10.5 * k, T.warn, 600);
        if (S.view.flow && !changed.has(u.id) && !im && bw > 160 && !n) text(it.step > 0 ? `Downstream · ${it.step}` : it.step < 0 ? "Caller" : "Selected", x + bw - (it.step > 0 ? 95 : 64) * k, y + 18 * k, 10 * k, it.step > 0 ? T.accent : T.text3, 600);
      }
    }
    ctx.globalAlpha = 1;
    drawOverview();
    tip();
    frameWidth = frameHeight = undefined;
  }
  const fmt = (n) => (n >= 10000 ? Math.round(n / 1000) + "k" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));

  // ------------------------------------------------------------ hover card
  const overview = document.createElement("canvas");
  overview.width = 320;
  overview.height = 198;
  let overviewBox, overviewColors;
  function drawOverview(){
    const mini=$("#overviewMap"), box=S.L.box, {x,y,k}=S.cam;
    mini.hidden=vw()<530 || (k<=fitCam(box).k*1.06 && S.L.items.length<18);
    if(mini.hidden)return;
    const pen=mini.getContext("2d");
    const scale=Math.min(300/box.w,178/box.h);
    const dx=160-(box.x+box.w/2)*scale,dy=99-(box.y+box.h/2)*scale;
    const colors = FC.join();
    if (overviewBox !== box || overviewColors !== colors) {
      overviewBox = box;
      overviewColors = colors;
      const layer = overview.getContext("2d");
      layer.clearRect(0,0,320,198);
      for (const i of S.L.items) {
        layer.fillStyle = FC[i.floor];
        layer.fillRect(dx+i.x*scale,dy+i.y*scale,i.w*scale,i.h*scale);
      }
    }
    pen.clearRect(0,0,320,198);
    pen.drawImage(overview,0,0);
    pen.strokeStyle="#fff";pen.lineWidth=3;
    pen.strokeRect(dx+(x-vw()/2/k)*scale,dy+(y-vh()/2/k)*scale,vw()/k*scale,vh()/k*scale);
    mini.onclick=e=>animate({k,x:(e.offsetX*320/mini.clientWidth-dx)/scale,y:(e.offsetY*198/mini.clientHeight-dy)/scale},200);
  }

  function tip() {
    const t = $("#atlas-tip"), it = S.hover;
    if(!it&&S.edge&&!S.anim){
      const {l,a,b,x,y}=S.edge;
      const name=i=>i.g?.name||i.u.name;
      const describe={http:"sends a request to",calls:"calls",handles:"is handled by",renders:"displays",writes:"writes to",reads:"reads from",depends:"depends on",enqueues:"queues work for"};
      t.textContent=name(a)+" "+(describe[l.kind]||l.kind)+" "+name(b)+" · "+Object.entries(l.kinds).map(([kind,n])=>n+" "+kind).join(", ");
      t.hidden=false;
      t.style.left=Math.max(2,Math.min(vw()-t.offsetWidth,x+12))+"px";
      t.style.top=Math.max(45,Math.min(wrap.clientHeight-t.offsetHeight,y+60))+"px";
      return;
    }
    if (!it || S.anim) { t.hidden = true; return; }
    let html;
    if (it.g && it.out !== undefined) html = `<b>${esc(it.g.name)}</b><br>${it.out} links out, ${it.in} in<br><i>click to go there</i>`;
    else if (it.g) {
      const g = it.g;
      html = `<b>${esc(g.name)}</b><br>${g.floors.map((c, f) => (c ? `${FLOORS[f]}: ${c}` : "")).filter(Boolean).join(" · ")}`
        + (g.eps ? `<br>${g.eps} API endpoints, ${g.untested} with no test` : "") + (g.issues ? `<br>${g.issues} issues` : "")
        + `<br><i>click to go inside</i>`;
    } else {
      const u = it.u;
      html = `<b>${esc(u.name)}</b><br>${esc(TAG[u.kind] || u.kind)} · ${esc(u.file || "")}${u.line ? ":" + u.line : ""}`
        + (issuesOf.get(u.id) ? `<br>${issuesOf.get(u.id)} issues` : "") + `<br><i>click: details · double-click: its flow</i>`;
    }
    t.innerHTML = html; t.hidden = false;
    const [x, y] = toScreen(it.x + it.w, it.y);
    t.style.left = Math.min(vw() - 260, x + 10) + "px"; t.style.top = Math.max(8, y) + "px";
  }
  function hit(sx, sy) {
    const [x, y] = toWorld(sx, sy);
    const inside = (o) => x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h;
    return S.L.items.find(inside) || S.L.ghosts.find(inside) || null;
  }

  // ------------------------------------------------------------ top bar: where you are, lens, tests, back to 3D
  function crumbs() {
    const views = [...S.stack, S.view];
    return views.map((v, i) => {
      const label = v.flow ? "Flow · " + (units.get(v.flow)?.name || "?") : v.g.name;
      return i === views.length - 1 ? `<b>${esc(label)}</b>` : `<button class="pathLink" data-crumb="${i}">${esc(label)}</button>`;
    }).join(" <span>›</span> ");
  }
  // one + or − press: zoom about the middle; past the edge of this level it goes in or out a level
  function step(dir) {
    if (S.anim) return;
    const fit = fitCam(S.L.box);
    if (dir < 0 && S.cam.k <= fit.k * 1.02) { if (S.stack.length) up(); return; }
    let to = null;
    if (dir > 0) {
      // aim at the box under the middle of the view, or the nearest one, so repeated + keeps going deeper
      const [cx, cy] = toWorld(vw() / 2, vh() / 2);
      const it = hit(vw() / 2, vh() / 2) || S.L.items.filter((i) => !i.out).sort((a, b) => Math.hypot(a.x + a.w / 2 - cx, a.y + a.h / 2 - cy) - Math.hypot(b.x + b.w / 2 - cx, b.y + b.h / 2 - cy))[0];
      if (it && !it.out && it.w * S.cam.k * 1.4 > vw() * .6) { if (it.g || (it.u && !S.view.flow)) { enter(it); return; } }
      if (it) { const k = Math.min(12, S.cam.k * 1.4); to = { k, x: cx + (it.x + it.w / 2 - cx) * .5, y: cy + (it.y + it.h / 2 - cy) * .5 }; }
    }
    const k = dir > 0 ? Math.min(12, S.cam.k * 1.4) : Math.max(fit.k, S.cam.k / 1.4);
    animate(to || { ...S.cam, k, x: dir < 0 && k === fit.k ? fit.x : S.cam.x, y: dir < 0 && k === fit.k ? fit.y : S.cam.y }, 200);
  }
  // one browser-history entry per level, so Back (button, Alt+←, trackpad swipe) goes up instead of leaving
  function forward(){
    if(!future.length)return;
    S.stack.push(S.view);
    open(future.shift(),{traversing:true});
  }
  // A search or issue jump can cross several levels in a single browser entry.
  const visits=new Map();
  let visit=0;
  function syncHistory(){
    if(S.popping)return;
    const id=++visit;
    visits.set(id,{view:S.view,stack:S.stack.slice(),future:future.slice()});
    if(visits.size>100)visits.delete(visits.keys().next().value);
    const method=id===1?"replaceState":"pushState";
    history[method]({...history.state,keelVisit:id},"",location.href);
  }
  addEventListener("popstate",e=>{
    const saved=visits.get(e.state?.keelVisit);
    if(!saved||!S.mounted||document.body.dataset.view!=="map")return;
    S.popping=true;
    try{
      S.stack=saved.stack.slice();S.lens=saved.view.lens;
      future=saved.future.slice();
      open(saved.view,{traversing:true});
    }finally{S.popping=false}
  });
  function renderBar() {
    const n = S.L.items.length;
    $("#atlas-bar").innerHTML = `
      <div class="crumbs">${S.stack.length ? `<button class="back" data-up title="go back up one level (Esc, Backspace or the browser Back)">← Back</button>` : ""}${future.length?'<button class="back" data-forward title="Go forward">Forward →</button>':""}${crumbs()}</div>
      <div class="ctl">
        <span class="seg"><button data-lens="folders" class="${S.lens === "folders" ? "on" : ""}">Folders</button><button data-lens="api" class="${S.lens === "api" ? "on" : ""}">API</button><button data-lens="services" class="${S.lens==="services"?"on":""}" title="Group by inferred service or package">Services</button></span>
        <label><input type="checkbox" id="atlas-tests" ${S.tests ? "checked" : ""}> tests</label>
        ${G.diff ? `<button data-pr class="${S.pr ? "on" : ""}" title="Highlight the comparison (${esc(G.diff.base)} → ${esc(G.diff.head)}) and what runs that code">Diff · ${changed.size} changed · ${impacted.size} affected</button>` : ""}
        <button data-export title="Save the visible diagram as a PNG">Export</button>
        <button data-3d title="show what is inside this level in 3D">Open in 3D</button>
      </div>`;
    const trail=$("#atlas-bar .crumbs");trail.scrollLeft=trail.scrollWidth;
    $("#atlas-hint").textContent = `${n} groups · Scroll to zoom · Drag to pan · Esc to return`;
  }

  // the 3D view shows only what is inside the level you are on
  function scopeIds() {
    if (!S.view || (!S.view.flow && !S.view.g.parent)) return null;
    if (S.view.flow) return new Set(flowOf(S.view.flow).keys());
    const ids = new Set(); eachUnit(S.view.g, (u) => ids.add(u.id));
    return ids;
  }
  function syncScope() { if (window.keel?.state) window.keel.state.scope = scopeIds(); }

  // ------------------------------------------------------------ input
  function bind() {
    let drag = null, moved = false, lastClick = 0;
    cv.addEventListener("contextmenu",e=>{
      e.preventDefault();
      const it=hit(e.offsetX,e.offsetY);
      if(it?.u)window.keelMenu?.(it.u.id,e);
      else if(it?.g)window.keelGroup?.(it.g.name,e,()=>goTo(it.g));
    });
    cv.addEventListener("pointerdown", (e) => { if(e.button!==0)return; drag = { x: e.clientX, y: e.clientY, cam: { ...S.cam } }; moved = false; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener("pointermove", (e) => {
      const r = cv.getBoundingClientRect();
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
        if (moved) S.anim = null;
        S.cam.x = drag.cam.x - dx / S.cam.k; S.cam.y = drag.cam.y - dy / S.cam.k; draw();
        return;
      }
      const h = hit(e.clientX - r.left, e.clientY - r.top);
      if(!h&&!S.anim){
        const x=e.clientX-r.left,y=e.clientY-r.top;
        ctx.save();ctx.lineWidth=12;
        const edge=S.strokes?.find(item=>x>=item.left && x<=item.right && y>=item.top && y<=item.bottom && ctx.isPointInStroke(item.curve,x*dpr,y*dpr));
        ctx.restore();S.edge=edge?{...edge,x,y}:null;tip();
      }else S.edge=null;
      if (h !== S.hover) { S.hover = h; cv.style.cursor = h ? "pointer" : "grab"; draw(); }
    });
    cv.addEventListener("pointerup", (e) => {
      if(!drag || e.button!==0)return;
      const wasDrag = moved; drag = null;
      if (wasDrag) return;
      const r = cv.getBoundingClientRect();
      const it = hit(e.clientX - r.left, e.clientY - r.top);
      const now = performance.now(), dbl = now - lastClick < 320; lastClick = now;
      if (!it) return;
      if (it.out !== undefined) { goTo(it.g); return; }
      if (it.g) { enter(it); return; }
      if (dbl) enter(it);
      else window.keel?.select(it.u.id, { keepTrail: false });
    });
    cv.addEventListener("pointerleave", () => { S.hover = null; S.edge=null; draw(); });
    cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
      const [wx, wy] = toWorld(sx, sy);
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015));
      S.cam.k = Math.min(12, Math.max(.05, S.cam.k * f));
      S.cam.x = wx - (sx - vw() / 2) / S.cam.k; S.cam.y = wy - (sy - vh() / 2) / S.cam.k;
      // zoomed far into one box: open it; zoomed far out: go back up
      const it = hit(vw() / 2, vh() / 2);
      if (f > 1 && it && !it.out && it.w * S.cam.k > vw() * .7 && (it.g || S.cam.k > 3)) { if (it.g) enter(it); }
      else if (f < 1 && S.stack.length && S.cam.k < fitCam(S.L.box).k * .45) up();
      draw();
    }, { passive: false });
    $("#atlas-bar").addEventListener("click", (e) => {
      if (e.target.closest("[data-up]")) { up(); return; }
      if(e.target.closest("[data-forward]")){forward();return}
      const c = e.target.closest("[data-crumb]");
      if (c) { up(+c.dataset.crumb); return; }
      const l = e.target.closest("[data-lens]");
      if (l && l.dataset.lens !== S.lens) { S.lens = l.dataset.lens; localStorage.setItem("keel.mapLens", S.lens); S.stack = []; open({ lens: S.lens, g: lens(S.lens).root }); return; }
      if (e.target.closest("[data-pr]")) { S.pr = !S.pr; renderBar(); draw(); return; }
      if(e.target.closest("[data-export]")){
        const image=document.createElement("canvas");
        const band=Math.round(64*dpr);image.width=cv.width;image.height=cv.height+band;
        const pen=image.getContext("2d");
        pen.fillStyle=document.body.classList.contains("theme")?"#eef4fa":"#0b1019";
        pen.fillRect(0,0,image.width,image.height);pen.drawImage(cv,0,band);
        pen.fillStyle=document.body.classList.contains("theme")?"#122637":"#e4efff";
        pen.font="600 "+16*dpr+"px system-ui";
        pen.fillText(G.meta.name+" · "+(S.view.g?.name||units.get(S.view.flow)?.name||"Overview"),22*dpr,26*dpr,image.width-44*dpr);
        pen.font=12*dpr+"px system-ui";
        pen.fillText("Keel   /   "+(G.meta.branch||"Local map")+"   /   "+S.L.items.length+" groups   /   Inferred from source",22*dpr,46*dpr,image.width-44*dpr);
        image.toBlob(blob=>{
          if(!blob)return;
          const a=document.createElement("a");
          a.download="keel-map.png";a.href=URL.createObjectURL(blob);a.click();
          setTimeout(()=>URL.revokeObjectURL(a.href),30000);
        });return;
      }
      if (e.target.closest("[data-fit]")) { animate(fitCam(S.L.box), 260); return; }
      if (e.target.closest("[data-3d]")) { syncScope(); window.keel?.applyView("3d"); }
    });
    $("#atlas-bar").addEventListener("change", (e) => {
      if (e.target.id === "atlas-tests") { S.tests = e.target.checked; cache.clear(); open(S.view); }
    });
    $("#atlas-zoom").addEventListener("click", (e) => {
      const b = e.target.closest("[data-step]");
      if (!b) return;
      const d = b.dataset.step;
      if (d === "fit") animate(fitCam(S.L.box), 260);
      else if (d === "up") up();
      else step(d === "in" ? 1 : -1);
    });
    addEventListener("keydown", (e) => {
      if (e.altKey||e.metaKey||e.ctrlKey||!cv.clientWidth || document.body.dataset.view !== "map" || e.target?.matches?.("input, textarea, select")) return;
      if (e.key === "Escape" || e.key === "Backspace") { e.preventDefault(); up(); }
      else if (e.key === "+" || e.key === "=") step(1);
      else if (e.key === "-") step(-1);
      else if (e.key === "0") animate(fitCam(S.L.box), 260);
    });
    addEventListener("resize", draw);
  }

  // jump to a group from anywhere (a ghost box, a search result)
  function goTo(g, highlight) {
    const chain = [];
    for (let a = g; a; a = a.parent) chain.unshift(a);
    S.stack = chain.slice(0, -1).map((x) => ({ lens: S.lens, g: x }));
    open({ lens: S.lens, g });
    if (highlight) S.pulse = { id: highlight, t: performance.now() };
  }
  function reveal(id) {
    if (!S.mounted || !units.has(id)) return;
    if (S.view?.flow && S.L.items.some((it) => it.u?.id === id)) { S.pulse = { id, t: performance.now() }; draw(); return; }
    let h = lens(S.lens).home.get(id);
    if (!h && S.lens === "api") { S.lens = "folders"; h = lens("folders").home.get(id); }
    if (!h) return;
    if (S.view && !S.view.flow && S.view.g === h) { S.pulse = { id, t: performance.now() }; draw(); return; }
    goTo(h, id);
  }

  function mount() {
    if (!S.mounted) {
      S.mounted = true;
      wrap = $("#atlas");
      wrap.innerHTML = `<div id="atlas-bar"></div><canvas id="atlas-cv"></canvas><canvas id="overviewMap" width="320" height="198" title="Click to reposition the map" hidden></canvas><div id="atlas-tip" hidden></div><div id="atlas-list" role="group"></div><div id="atlas-hint"></div>
        <div id="atlas-zoom"><button data-step="in" title="zoom in · goes inside the box in the middle when it fills the view (+)">+</button><button data-step="out" title="zoom out · goes back up a level when the whole level is in view (−)">−</button><button data-step="fit" title="fit this level (0)">Fit</button><button data-step="up" title="go back up one level (Esc)">↑</button></div>`;
      cv = $("#atlas-cv"); ctx = cv.getContext("2d"); dpr = Math.min(2, devicePixelRatio || 1);
      cv.tabIndex=0;cv.setAttribute("aria-label","Architecture map. Arrow keys select a unit. Enter opens it.");
      cv.onkeydown=e=>{
        if(!S.L.items.length)return;
        if(e.key==="Enter"&&S.hover){
          if(S.hover.g)enter(S.hover);else window.keel.select(S.hover.u.id);
        }else if(e.key.startsWith("Arrow")){
          e.preventDefault();
          const items=S.L.items;
          const n=items.indexOf(S.hover);
          S.hover=items[n<0?0:(n+(["ArrowLeft","ArrowUp"].includes(e.key)?-1:1)+items.length)%items.length];
          const it=S.hover;cv.setAttribute("aria-label",it.g?.name||it.u.name);
          const [x,y]=toScreen(it.x,it.y);
          if(x<0||y<0||x+it.w*S.cam.k>vw()||y+it.h*S.cam.k>vh())animate({...S.cam,x:it.x+it.w/2,y:it.y+it.h/2},130);
          draw();
        }
      };
      bind();
      new ResizeObserver(()=>{
        if(vw()&&vh()&&S.L){
          Object.assign(S.L,place(S.L.items,S.L.ghosts,S.view));
          S.cam=fitCam(S.L.box);
          S.anim=null;draw();
        }
      }).observe(cv);  // the details drawer opening or the window resizing
      const t0 = performance.now();
      open({ lens: S.lens, g: lens(S.lens).root });
      window.keelAtlas.buildMs = Math.round(performance.now() - t0);
      draw();
    } else { syncScope(); draw(); }
  }
  // open the Map at the part a System-view box stands for
  function openPart(id, proc) {
    if (!S.mounted) mount();
    if (S.lens !== "folders") { S.lens = "folders"; localStorage.setItem("keel.mapLens", "folders"); }
    const root = lens("folders").root;
    const find = (pred) => { const q = [root]; while (q.length) { const g = q.shift(); if (pred(g)) return g; q.push(...g.kids); } return null; };
    let g = null;
    if (id === "db" || id === "replica" || id === "cache") g = find((x) => x.kind === "data");
    else if (id.startsWith("ext:") || id.startsWith("int:")) {
      const name = id.slice(4), u = G.nodes.find((n) => n.kind === "external" && n.name === name);
      if (u) { reveal(u.id); return; }
      g = find((x) => x.kind === "outside");
    } else {
      // a server file (dashboard.server.js): open its first endpoint
      const ep = proc && /\.[cm]?[jt]s$/.test(proc) && G.nodes.find((n) => n.kind === "endpoint" && n.server === proc);
      if (ep) { reveal(ep.id); return; }
      const want = (proc && proc !== "API" ? proc : id.startsWith("app:") ? id.slice(4) : "").toLowerCase();
      if (want) g = find((x) => x.kind === "folder" && x.name.toLowerCase().split("/").includes(want))
        || find((x) => x.kind === "folder" && x.name.toLowerCase().startsWith(want));
    }
    if (g) goTo(g); else { S.stack = []; open({ lens: "folders", g: root }); }
  }
  // open the i-th box of this level (keyboard and tests)
  const enterItem = (i) => { const it = S.L.items[i]; if (it) enter(it); };
  // open one unit's own flow (what calls it, what it runs): used when an issue is clicked
  function showFlow(id) {
    if (!units.has(id)) return;
    if (!S.mounted) mount();
    if (S.view?.flow === id) { S.pulse = { id, t: performance.now() }; draw(); return; }
    S.stack.push(S.view);
    open({ lens: S.lens, flow: id });
  }
  function syncPR() {
    S.prOnly = !!window.keel.state.prOnly;
    if (S.prOnly) {
      S.pr = true;
      S.previousTests = S.tests;
      S.tests = true;
    } else if (S.previousTests !== undefined) S.tests = S.previousTests;
    if (!S.mounted) return;
    S.stack = [];
    open({lens:S.lens, g:lens(S.lens).root});
  }
  window.keelAtlas = { syncPR, home:()=>{if(!S.mounted)mount();S.stack=[];open({lens:S.lens,g:lens(S.lens).root})}, draw, mount, reveal, openPart, scopeIds, enterItem, showFlow, up: () => up(), state: S };
  if (document.body.dataset.view === "map") mount();
})();
