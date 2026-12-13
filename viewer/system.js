/* keel System view: the codebase as a system design, boxes for each running part, with simulated traffic between them.
   Every box and every suggestion comes from the map (endpoints, tables, jobs, outside services and findings).
   Capacity numbers are estimates from the code's shape and the server sizes in keel.json → capacity, never measurements. */
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (x) => (x >= 1e4 ? Math.round(x / 1e3) + "k" : x >= 1000 ? (x / 1e3).toFixed(1) + "k" : x >= 10 ? Math.round(x) : x.toFixed(1));
  const C = { ok: "#7dffa8", warn: "#ffc23d", bad: "#ff4545", dim: "#5c7a6e", edge: "rgba(125,255,168,.25)" };
  const tone = (u) => (u > 1 ? C.bad : u > 0.7 ? C.warn : C.ok);

  // ------------------------------------------------------------ the system, read from the map
  function readSystem(h) {
    const G = window.KEEL;
    const nodes = G.nodes;
    const kinds = (k) => nodes.filter((n) => n.kind === k);
    const httpIn = new Map();
    for (const e of G.edges) if (e.kind === "http") httpIn.set(e.target, (httpIn.get(e.target) || 0) + 1);
    const eps = kinds("endpoint");
    // traffic share: endpoints called from more places in the apps get more of the traffic
    const weight = (e) => 1 + (httpIn.get(e.id) || 0);
    const total = eps.reduce((s, e) => s + weight(e), 0) || 1;
    const costs = eps.map((e) => ({ e, w: weight(e) / total, c: h.costOf(e.id) }));
    const reads = new Map(), writers = new Map();
    for (const e of G.edges) {
      if (e.kind === "reads") reads.set(e.target, (reads.get(e.target) || 0) + 1);
      if (e.kind === "writes") writers.set(e.target, (writers.get(e.target) || 0) + 1);
    }
    const groups = Object.create(null);
    for (const x of costs) { const g = x.e.server || (x.e.group || "api").split(".").pop(); (groups[g] ??= { name: g, share: 0, eps: 0, ids: [] }).share += x.w; groups[g].eps++; groups[g].ids.push(x.e.id); }
    const apps = [...new Set(kinds("page").map((p) => p.app).filter(Boolean))];
    return {
      apps: apps.length ? apps : kinds("page").length ? ["app"] : [], eps, costs,
      tables: kinds("table"), jobs: kinds("job"), externals: kinds("external"),
      hotReads: kinds("table").sort((a, b) => (reads.get(b.id) || 0) - (reads.get(a.id) || 0)).slice(0, 3).map((t) => t.name),
      groups: Object.values(groups).sort((a, b) => b.share - a.share),
      loops: (G.findings || []).filter((f) => f.rule === "performance.query-in-loop" && f.scope !== "dev"),
      unbounded: (G.findings || []).filter((f) => f.rule === "performance.unbounded-list" && f.scope !== "dev"),
    };
  }

  // one feature on its own: only its endpoints' traffic, and only the parts of the backend it touches
  function focus(sys, ids) {
    if (!ids) return sys;
    const keep = new Set(ids);
    const costs = sys.costs.filter((x) => keep.has(x.e.id));
    const total = costs.reduce((a, x) => a + x.w, 0) || 1;
    const used = (pick) => [...new Map(costs.flatMap((x) => pick(x.c)).map((n) => [n.id, n])).values()];
    const tables = used((c) => c.tables);
    const loops = new Set(costs.flatMap((x) => x.c.loops.map((f) => f.id)));
    return {
      ...sys, costs: costs.map((x) => ({ ...x, w: x.w / total })), eps: costs.map((x) => x.e),
      tables, externals: used((c) => c.ext), jobs: costs.some((x) => x.c.jobs) ? sys.jobs : [],
      hotReads: tables.slice(0, 3).map((t) => t.name), loops: sys.loops.filter((f) => loops.has(f.id)),
      groups: sys.groups.filter((g) => g.ids.some((i) => keep.has(i))),
    };
  }
  function featureOptions(sys) {
    const G = window.KEEL;
    const watched = (G.config?.watch || []).map((w) => ({ name: w.name, ep: sys.eps.find((e) => e.name === w.endpoint || e.path === w.endpoint || e.id === w.endpoint) })).filter((x) => x.ep);
    const busiest = [...sys.costs].sort((a, b) => b.w - a.w).map((x) => x.e);
    return { areas: sys.groups.filter((g) => g.eps > 0), watched, busiest };
  }
  function featureIds(sys, key) {
    if (!key || key === "all") return null;
    if (key.startsWith("area:")) return sys.groups.find((g) => g.name === key.slice(5))?.ids || null;
    return sys.eps.some(e => e.id === key.slice(3)) ? [key.slice(3)] : null;
  }

  // ------------------------------------------------------------ upgrades the team can try, each grounded in something the map found
  function upgradesFor(sys) {
    const ext = sys.externals.filter((x) => x.name !== "HTTP").map((x) => x.name);
    const busiest = sys.groups[0];
    return [
      sys.loops.length && { id: "batch", icon: "⚡", title: "Fetch lists in one query", cost: "code", why: `${sys.loops.length} place${sys.loops.length > 1 ? "s" : ""} ask the database once per item (${sys.loops.slice(0, 2).map((f) => f.node.split(".").pop()).join(", ")}).`, apply: (m) => ({ ...m, loopFactor: 1 }) },
      sys.tables.length && { id: "cache", icon: "◇", title: "Add a cache (Redis) for hot reads", cost: "$", why: `The most-read tables are ${sys.hotReads.join(", ")}. Caching them takes most reads off the database.`, apply: (m) => ({ ...m, cacheHit: 0.7 }), box: "cache" },
      sys.tables.length && { id: "replica", icon: "⧉", title: "Add a database read replica", cost: "$$", why: "Reads go to a copy of the database, so writes keep the main one to themselves.", apply: (m) => m, count: "replicas" },
      ext.length && { id: "queue", icon: "⇢", title: `Move ${ext.slice(0, 2).join(" and ")} calls to background workers`, cost: "code", why: "People stop waiting on outside companies, and a slow outside service no longer ties up the API's threads.", apply: (m) => ({ ...m, extInline: 0 }), box: "workers" },
      { id: "scale", icon: "▣", title: "Run a second API server behind a load balancer", cost: "$$", why: "Doubles CPU and threads. Needs the API to keep no state in memory between requests.", apply: (m) => m, count: "servers" },
      busiest && sys.groups.length > 2 && { id: "split", icon: "◈", title: `Split "${busiest.name}" into its own service`, cost: "$$$", why: `It takes about ${Math.round(busiest.share * 100)}% of traffic (${busiest.eps} endpoints). On its own it can scale without the rest, and a spike there stops slowing everything else down.`, apply: (m) => ({ ...m, instances: m.instances * (1 + busiest.share) }), box: "split" },
      { id: "fast", icon: "⚙", title: "Rewrite the hottest CPU path in Go or Rust", cost: "$$$", why: "Only worth it when CPU is the limit: compiled code does the same work with a fraction of the CPU. Usually the last step, after the cheaper fixes.", apply: (m) => ({ ...m, cpuFactor: m.cpuFactor * 0.35 }) },
    ].filter(Boolean);
  }

  // ------------------------------------------------------------ simulate the whole system at a traffic level
  function simulate(sys, p, rps, mods) {
    let cpu = 0, q = 0, ext = 0, lat = 0;
    for (const { w, c } of sys.costs) {
      const loopQ = c.loops.length * (mods.loopFactor ?? p.itemsPerList);
      const qq = c.db + loopQ;
      const cc = (1.2 + 0.12 * c.units + 0.08 * qq + 0.02 * p.itemsPerList * c.unbounded.length) * mods.cpuFactor;
      const ee = c.ext.length * mods.extInline;
      cpu += w * cc; q += w * qq; ext += w * c.ext.length; lat += w * (cc + qq * p.dbMs + ee * p.externalMs);
    }
    const dbQ = q * (1 - (mods.cacheHit || 0) * 0.8);  // the cache serves most reads
    const load = {
      api: (rps * cpu) / (p.cores * 1000 * mods.instances),
      threads: (rps * lat) / (p.workers * p.threads * 1000 * mods.instances),
      db: (rps * dbQ * p.dbMs) / (p.dbPool * 1000 * mods.dbScale),
      cache: mods.cacheHit ? (rps * q * 0.8) / 50000 : 0,
      workers: mods.extInline ? 0.05 : Math.min(2, (rps * ext * p.externalMs) / (p.workers * p.threads * 1000)),
      ext: rps * ext,
    };
    const worst = Math.max(load.api, load.threads, load.db);
    const bottleneck = worst === load.db ? "database" : worst === load.api ? "API CPU" : "API threads";
    return { load, worst, bottleneck, cap: rps / Math.max(worst, 1e-9), fail: worst > 1 ? 1 - 1 / worst : 0, lat };
  }

  // ------------------------------------------------------------ drawing
  const S = { rps: 100, profile: null, added: new Set(), servers: 1, replicas: 0, packets: [], raf: 0, mounted: false };
  const BASE = () => ({ loopFactor: undefined, cpuFactor: 1, extInline: 1, cacheHit: 0, dbScale: 1, instances: 1 });
  // the modifiers for a set of upgrades plus server and replica counts
  function modsFor(ups, added, servers, replicas) {
    let m = BASE();
    for (const u of ups) if (added.has(u.id)) m = u.apply(m);
    return { ...m, instances: m.instances * servers, dbScale: m.dbScale * (1 + 0.8 * replicas) };
  }
  // the growth path: starting from today's system, raise traffic until something nears its limit (80% busy), add the cheapest
  // fix for whatever is busiest, and repeat. Each step records the traffic at which it becomes needed. Code fixes come first,
  // then caching and workers, then more servers and replicas; a compiled rewrite only once many servers are not enough.
  function ladderFor(sys, ups, p) {
    const has = new Set(ups.map((u) => u.id));
    const cfg = { added: new Set(), servers: 1, replicas: 0 };
    const steps = [];
    for (let i = 0; i < 120; i++) {
      const cap = simulate(sys, p, 1, modsFor(ups, cfg.added, cfg.servers, cfg.replicas)).cap;
      const at = cap * 0.8;
      if (at > 2e6) break;
      const r = simulate(sys, p, at, modsFor(ups, cfg.added, cfg.servers, cfg.replicas));
      let step = null;
      const want = (id) => has.has(id) && !cfg.added.has(id);
      if (r.bottleneck === "database") {
        if (want("batch")) step = { id: "batch" };
        else if (want("cache")) step = { id: "cache" };
        else if (cfg.replicas < 8) step = { id: "replica", n: cfg.replicas + 1 };
      } else {
        if (r.bottleneck === "API threads" && want("queue")) step = { id: "queue" };
        else if (want("batch") && sys.loops.length) step = { id: "batch" };
        else if (cfg.servers >= 12 && want("fast")) step = { id: "fast" };
        else if (cfg.servers < 64) step = { id: "scale", n: cfg.servers + 1 };
      }
      if (!step) { steps.push({ id: "rethink", at, why: r.bottleneck }); break; }
      if (step.id === "scale") cfg.servers = step.n; else if (step.id === "replica") cfg.replicas = step.n; else cfg.added.add(step.id);
      steps.push({ ...step, at, why: r.bottleneck, cfg: { added: new Set(cfg.added), servers: cfg.servers, replicas: cfg.replicas } });
    }
    return steps;
  }
  // consecutive "one more server" or "one more replica" steps read as one line
  function groupSteps(ladder) {
    const out = [];
    for (const st of ladder) {
      const g = out[out.length - 1];
      if (g && (st.id === "scale" || st.id === "replica") && g[0].id === st.id) g.push(st); else out.push([st]);
    }
    return out;
  }
  // the configuration the growth path reaches at a traffic level
  function configAt(ladder, rps) {
    let cfg = { added: new Set(), servers: 1, replicas: 0 };
    for (const st of ladder) if (st.at <= rps && st.cfg) cfg = st.cfg;
    return cfg;
  }
  // servers can be plain names or {name, kind}; front ends (Angular, React…) are clients, not API processes
  const FRONT = new Set(["angular", "react", "vue", "next", "svelte", "nuxt"]);
  const srvOf = (e) => e.server || e.servers?.[0] || e.repo || "API";
  const serverNames = () => (window.KEEL.servers || []).filter((x) => !FRONT.has(x?.kind)).map((x) => (typeof x === "string" ? x : x?.name)).filter(Boolean);
  function layout(sys) {
    const boxes = [];
    const add = (id, x, y, title, sub, kind = "") => boxes.push({ id, x, y, w: 170, h: 78, title, sub, kind });
    const appsY = 120, mid = 260;
    const appsShown = sys.apps.length > 5 ? sys.apps.slice(0, 4) : sys.apps;
    appsShown.forEach((a, i) => add(`app:${a}`, 40, appsY + i * 110, a === "app" ? "Front end" : `${a} app`, "people click here", "client"));
    if (appsShown.length < sys.apps.length) add("app:more", 40, appsY + appsShown.length * 110, `+${sys.apps.length - appsShown.length} more apps`, "double-click to open", "client");
    if (!sys.apps.length) add("app:clients", 40, mid, "Callers", "scripts, other services", "client");
    const lb = S.servers > 1 || S.added.has("split");
    if (lb) add("lb", 250, mid, "Load balancer", "spreads requests", "lb");
    const apiX = lb ? 460 : 300;
    const processes = [...new Set([...sys.eps.map(e => srvOf(e)), ...(!S.feature || S.feature === "all" ? serverNames() : [])])];
    if (!processes.length) processes.push("API");
    const apiId = i => i === 0 ? "api" : "api"+i;
    processes.forEach((name,i) => {
      const count = sys.eps.filter(e => srvOf(e) === name).length;
      add(apiId(i),apiX,mid - 50 + 102*i,(name === "API" ? "API server" : name) + (S.servers > 1 ? " ×"+S.servers : ""),count+" endpoints","api");
      boxes[boxes.length - 1].process = name;
    });
    if (S.added.has("split")) add("svc", apiX, mid - 50 + 102*processes.length, (sys.groups[0]?.name || "API").slice(-14)+" service", "split out", "api");
    const dataX = apiX + 260;
    if (S.added.has("cache")) add("cache", dataX, mid - 160, "Cache (Redis)", `hot: ${sys.hotReads.slice(0, 2).join(", ")}`, "cache");
    if (sys.tables.length) add("db", dataX, mid - 50, "Database", `${sys.tables.length} tables`, "db");
    if (S.replicas) add("replica", dataX, mid + 60, S.replicas > 1 ? `Read replicas ×${S.replicas}` : "Read replica", "copies for reads", "db");
    const queued = sys.jobs.length || S.added.has("queue");
    if (queued) add("workers", dataX, mid + (S.replicas ? 170 : 80), "Queue + workers", `${sys.jobs.length + (S.added.has("queue") ? 1 : 0)} kinds of background job`, "workers");
    // big systems: show the 6 busiest outside services, the rest as one box you can open in the Map
    const extShown = sys.externals.length > 7 ? sys.externals.slice(0, 6) : sys.externals;
    extShown.forEach((x, i) => add(`ext:${x.name}`, dataX + 250, 60 + i * 95, x.name, "outside company", "ext"));
    if (extShown.length < sys.externals.length) add("ext:more", dataX + 250, 60 + extShown.length * 95, `+${sys.externals.length - extShown.length} more`, "double-click to open", "ext");
    const links = [];
    const ids = new Set(boxes.map((b) => b.id));
    const apis = boxes.filter((b) => b.kind === "api").map((b) => b.id);
    const lookup = new Map(window.KEEL.nodes.map(n=>[n.id,n]));
    for (const edge of window.KEEL.edges) {
      if (edge.kind !== "http") continue;
      const target = lookup.get(edge.target);
      const dest = processes.indexOf(target ? srvOf(target) : "API");
      for (const server of lookup.get(edge.source)?.servers || []) {
        const src = processes.indexOf(server);
        if (src >= 0 && dest >= 0 && src !== dest && !links.some(l=>l[0]===apiId(src)&&l[1]===apiId(dest))) links.push([apiId(src),apiId(dest),"req"]);
      }
    }
    for (const b of boxes.filter((x) => x.kind === "client")) for (const t of lb ? ["lb"] : processes.map((_,i)=>apiId(i))) links.push([b.id, t, "req"]);
    if (lb) for (const a of apis) links.push(["lb", a, "req"]);
    for (const a of apis) {
      if (ids.has("cache")) links.push([a, "cache", "read"]);
      if (ids.has("db")) links.push([a, "db", "query"]);
      if (ids.has("replica")) links.push([a, "replica", "read"]);
      if (ids.has("workers")) links.push([a, "workers", "job"]);
      if (!S.added.has("queue")) for (const b of boxes.filter((x) => x.kind === "ext")) links.push([a, b.id, "ext"]);
    }
    if (S.added.has("queue")) for (const b of boxes.filter((x) => x.kind === "ext")) links.push(["workers", b.id, "ext"]);
    else if (ids.has("workers")) for (const b of boxes.filter((x) => x.kind === "ext").slice(0, 1)) links.push(["workers", b.id, "ext"]);
    // Start each long column near the top so the first viewport shows useful routes.
    if (processes.length > 5) {
      const starts = new Map();
      for (const b of boxes) starts.set(b.x, Math.min(starts.get(b.x) ?? Infinity, b.y));
      for (const b of boxes) b.y += 32 - starts.get(b.x);
    }
    return { boxes, links };
  }
  const boxLoad = (b, r) => (b.kind === "api" ? Math.max(r.load.api, r.load.threads) : b.kind === "db" ? r.load.db / (b.id === "replica" ? 1 : 1) : b.kind === "cache" ? r.load.cache
    : b.kind === "workers" ? r.load.workers : b.kind === "lb" ? r.load.api * 0.1 : b.kind === "ext" ? Math.min(1, r.load.ext / 2000) : 0);

  const F = window.keelFailures;
  Object.assign(S, {severity: 100, recovery: 90, repaired: false});
  function scenarios(sys, boxes) {
    const ids = list => list.map(n => n.id);
    const targets = boxes.map(b => {
      let kind = b.id === "replica" ? "replica" : b.kind;
      let nodes = sys.eps;
      if (b.id === "svc") nodes = sys.eps.filter(e => sys.groups[0].ids.includes(e.id));
      else if (kind === "api") nodes = sys.eps.filter(e => srvOf(e) === b.process);
      if (["db", "replica", "cache"].includes(kind)) nodes = sys.tables;
      if (kind === "workers") nodes = sys.jobs;
      if (kind === "ext") nodes = b.id === "ext:more" ? sys.externals.slice(6) : sys.externals.filter(n => n.name === b.title);
      if (kind === "client" && sys.apps.length) {
        nodes = sys.eps.filter(e => S.clients.get(e.id)?.has(b.id.slice(4)));
      }
      return {id:b.id, kind, name:b.title, ids:ids(nodes), queued:S.added.has("queue")};
    });
    for (const table of sys.tables) targets.push({id:"table:"+table.id, kind:"table", name:"Table · "+table.name, ids:[table.id]});
    const handlers = new Set(sys.eps.flatMap(e => S.handlers.get(e.id) || []));
    for (const id of handlers) {
      const n = S.idx.nodes.get(id);
      if (n) targets.push({id:"handler:"+id, kind:"handler", name:"Handler · "+n.name, ids:[id]});
    }
    return targets;
  }

  function incident(sys, boxes, r) {
    if (!sys.eps.length) return {html:'<p>Failure simulation needs mapped API endpoints.</p>'};
    S.idx ??= F.index(window.KEEL);
    if (!S.handlers) {
      S.handlers = new Map();
      for (const e of window.KEEL.edges) if (e.kind === "handles") {
        if (!S.handlers.has(e.source)) S.handlers.set(e.source, []);
        S.handlers.get(e.source).push(e.target);
      }
    }
    S.clients ??= new Map();
    if (sys.apps.length) for (const e of sys.eps) if (!S.clients.has(e.id)) {
      const callers = F.impact(S.idx, {costs:[{e}]}, {ids:[e.id]});
      S.clients.set(e.id, new Set(callers.screens.map(n => n.app)));
    }
    const targets = scenarios(sys, boxes);
    const target = targets.find(x => x.id === S.fault);
    const menu = `<section class="incident"><div class="sys-t">Failure simulator</div>
      <label>Fail a component<select id="fault"><option value="">Healthy · choose a failure</option>
      ${targets.map(t => `<option value="${esc(t.id)}" ${target === t ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>`;
    if (!target) {
      S.fault = "";
      return {html:menu+'<p>Click a box to test an outage. Double-click a box to go inside it in the Map.</p></section>'};
    }
    const {rows, affected, screens} = F.impact(S.idx, sys, target);
    const scoped = new Set(rows.map(x => x.e.id));
    const outside = sys === S.sys ? [] : F.impact(S.idx, S.sys, target).affected.filter(x => !scoped.has(x.e.id));
    const elsewhere = S.sys.groups.filter(g => g.ids.some(id => outside.some(x => x.e.id === id)));
    const [before, after] = F.compare(rows, r.fail, S.rps, S.severity/100, S.recovery/100, S.spare || Infinity);
    const [fix, advice] = F.fixes[target.kind];
    const current = S.repaired ? after : before;
    const pct = n => (100*n).toFixed(1)+"%";
    const options = (id, title, values) => `<label>${title}<select id="${id}">${values.map(n =>
      `<option value="${n}" ${S[id] === n ? "selected" : ""}>${n}%</option>`).join("")}</select></label>`;
    const card = (name, result, active) => `<div class="${active ? "selected" : ""}">${name}
      <strong>${pct(result.fail)}</strong>${fmt(result.failed)} failed/s<br>${fmt(result.delayed)} delayed/s</div>`;
    const entries = list => list.map(x => `<button data-inspect="${esc(x.e.id)}">${esc(x.e.name)} ↗</button>
      <small>${x.delayed ? "Background delay · " : ""}${esc(x.chain.slice(1).join(" → ") || target.name)}</small>`).join("");
    const safe = rows.filter(x => !x.hit && !x.delayed);
    const groups = sys.groups.filter(g => affected.some(x => g.ids.includes(x.e.id)));
    return {target, current, html:menu+`
      <div class="pair">${options("severity","Outage share",[10,25,50,75,100])}${options("recovery","Assumed recovery",[0,50,75,90,99,100])}</div>
      <label>Recovery capacity · requests per second<select id="spare">
        ${[0,10,50,100,500,1000,5000,10000].map(n => `<option value="${n}" ${(S.spare || 0) === n ? "selected" : ""}>${n || "No additional limit"}</option>`).join("")}
      </select></label>
      <div class="pair results">${card("Before fix",before,!S.repaired)}${card("After fix",after,S.repaired)}</div>
      <p>At ${fmt(S.rps)} req/s · ${pct(r.fail)} already fail under load. Delays count requests with stalled background work.</p>
      <b>${esc(fix)}</b><p>${esc(advice)}</p>
      <div class="actions"><button class="btn on" data-repair>${S.repaired ? "Show outage" : "Simulate fix"}</button><button class="btn" data-reset>Clear failure</button></div>
      <h3>${affected.length} of ${rows.length} endpoints exposed</h3>
      <p>${esc(groups.map(g=>g.name).join(", ") || "No dependency found in this scope")}</p>
      ${screens.length ? `<p>Linked screens · ${esc(screens.map(n=>n.name).join(", "))}</p>` : ""}
      ${entries(affected)}
      ${outside.length ? `<details><summary>Also exposed outside this scope (${outside.length})</summary>
        <p>${esc(elsewhere.map(g=>g.name).join(", "))} · excluded from rates above</p>${entries(outside)}</details>` : ""}
      <details><summary>No mapped dependency (${safe.length})</summary>${entries(safe)}</details>
      <p>What-if estimate only. Mapped calls are assumed required. Traffic uses relative caller counts. Recovery is your assumption about restored requests, not a measured fix. No live traffic or code changes.</p></section>`};
  }

  // ---------------------------------------------------------------- what one part of the system does
  function graphIndex() {
    if (S.gi) return S.gi;
    const G = window.KEEL, by = new Map(G.nodes.map((n) => [n.id, n])), into = new Map(), from = new Map();
    for (const e of G.edges) {
      (into.get(e.target) || into.set(e.target, []).get(e.target)).push(e);
      (from.get(e.source) || from.set(e.source, []).get(e.source)).push(e);
    }
    const issues = new Map();
    for (const f of G.findings || []) if (f.confidence !== "name-only") issues.set(f.node, (issues.get(f.node) || 0) + 1);
    return (S.gi = { by, into, from, issues });
  }
  const item = (n, extra = "") => `<li><button data-unit="${esc(n.id)}">${esc(n.name)}</button>${extra ? `<span>${extra}</span>` : ""}</li>`;
  const list = (title, rows, total) => rows.length ? `<div class="ab-l">${title}${total > rows.length ? ` · top ${rows.length} of ${total}` : ""}</div><ul class="ab-list">${rows.join("")}</ul>` : "";
  function aboutHtml(id, sys, boxes) {
    const b = boxes.find((x) => x.id === id);
    if (!b) return `<div class="about empty"><div class="sys-t" style="font-size:12px">What each part does</div><div class="sys-s">Click a box on the board to see what it does, what it talks to and its weak spots.</div></div>`;
    const { by, into, from, issues } = graphIndex();
    const G = window.KEEL;
    let what = "", body = "";
    if (b.kind === "api") {
      const eps = b.id === "svc" ? sys.eps.filter((e) => sys.groups[0].ids.includes(e.id)) : sys.eps.filter((e) => srvOf(e) === b.process);
      const share = new Map(sys.costs.map((x) => [x.e.id, x.w]));
      const top = [...eps].sort((a, c) => (share.get(c.id) || 0) - (share.get(a.id) || 0)).slice(0, 10);
      const untested = eps.filter((e) => !e.tests).length, open = eps.filter((e) => /No sign-in/.test(e.access || "")).length;
      what = `The server process that answers the API. ${eps.length} endpoints run here.`;
      body = `<div class="ab-k"><span><b>${eps.length}</b> endpoints</span><span><b>${untested}</b> with no test</span><span><b>${open}</b> with no sign-in seen</span></div>`
        + list("Busiest endpoints", top.map((e) => item(e, `${Math.round((share.get(e.id) || 0) * 100)}% of traffic${issues.get(e.id) ? " · ⚠ " + issues.get(e.id) : ""}`)), eps.length);
    } else if (b.kind === "db" && b.id !== "cache") {
      const rows = sys.tables.map((t) => { const es = into.get(t.id) || []; return { t, r: es.filter((e) => e.kind === "reads").length, w: es.filter((e) => e.kind === "writes").length }; })
        .sort((a, c) => c.r + c.w - a.r - a.w);
      what = b.id === "replica" ? "Copies of the database that take the reads, so the main one keeps up with writes." : `Where the data is kept: ${sys.tables.length} tables or collections.`;
      body = list("Most used tables", rows.slice(0, 10).map((x) => item(x.t, `${x.r} reads · ${x.w} writes`)), rows.length);
    } else if (b.kind === "cache") {
      what = "Keeps hot reads in memory so they skip the database.";
      body = list("Reads it would take", sys.hotReads.slice(0, 8).map((name) => { const t = sys.tables.find((x) => x.name === name); return t ? item(t) : `<li>${esc(name)}</li>`; }), sys.hotReads.length);
    } else if (b.kind === "workers") {
      what = "Background jobs that run outside the request, from a queue or a schedule.";
      body = list("Jobs", sys.jobs.slice(0, 10).map((j) => item(j, `${(into.get(j.id) || []).length} places start it`)), sys.jobs.length);
    } else if (b.kind === "ext") {
      const exts = b.id === "ext:more" ? sys.externals.slice(6) : sys.externals.filter((x) => x.name === b.title);
      if (b.id === "ext:more") { what = "The other outside services this system calls."; body = list("Services", exts.map((x) => item(x, `${(into.get(x.id) || []).length} callers`)), exts.length); }
      else {
        const callers = exts.flatMap((x) => (into.get(x.id) || []).map((e) => by.get(e.source))).filter(Boolean);
        what = `An outside company or service. ${callers.length} places in the code call it; if it is slow or down, those requests wait or fail.`;
        body = list("Code that calls it", callers.slice(0, 10).map((n) => item(n, n.file ? esc(n.file.split("/").pop()) : "")), callers.length);
      }
    } else if (b.kind === "client") {
      const app = b.id.slice(4);
      const pages = G.nodes.filter((n) => n.kind === "page" && (app === "clients" || app === "more" || (n.app || "app") === app || app === "app"));
      const calls = new Set();
      for (const pg of pages) for (const e of from.get(pg.id) || []) if (e.kind === "http") calls.add(e.target);
      what = b.id === "app:clients" ? "Whatever calls the API: scripts, other services, or apps keel did not read." : `The screens people use. ${pages.length} screens.`;
      body = list("Screens", pages.slice(0, 10).map((n) => item(n, n.path ? esc(n.path) : "")), pages.length);
    } else if (b.kind === "lb") {
      what = "Spreads requests over the API servers, so one busy or broken server does not take the site down.";
    }
    return `<div class="about"><div class="ab-h"><div><div class="sys-t" style="font-size:12px">${esc(b.title)}</div><div class="sys-s">${esc(what)}</div></div><button class="ab-x" data-pick="" title="close">×</button></div>
      ${body}<div class="actions"><button class="btn" data-fault-go="${esc(b.id)}">Simulate an outage here</button><button class="btn" data-open-map="${esc(b.id)}">Open in Map ↗</button></div></div>`;
  }

  // Preserve readable pixels per box even when a tall service list would shrink the SVG.
  function sizeBoard(port, mode, anchor) {
    const svg = port.querySelector("svg");
    const {width, height} = svg.viewBox.baseVal;
    const fit = Math.min(port.clientWidth / width, port.clientHeight / height);
    const scale = mode === "fit" ? fit : mode === "read" ? Math.max(1, Math.min(1.4, fit)) : mode;
    svg.style.width = width * scale + "px";
    svg.style.height = height * scale + "px";
    $(".sys-scale").textContent = Math.round(scale * 100) + "%";
    if (anchor) {
      const rect = svg.getBoundingClientRect();
      port.scrollBy(rect.left + anchor.x * scale - anchor.cx, rect.top + anchor.y * scale - anchor.cy);
    }
  }
  function zoomBoard(port, factor, event) {
    const rect = port.getBoundingClientRect(), svg = port.querySelector("svg");
    const cx = event?.clientX ?? rect.left + rect.width / 2;
    const cy = event?.clientY ?? rect.top + rect.height / 2;
    const box = svg.getBoundingClientRect(), scale = box.width / svg.viewBox.baseVal.width;
    S.zoom = Math.min(3, Math.max(0.1, scale * factor));
    sizeBoard(port, S.zoom, {cx, cy, x:(cx-box.left)/scale, y:(cy-box.top)/scale});
  }
  const resizeBoard = new ResizeObserver(([entry]) => {
    if (entry.target.isConnected && entry.target.clientWidth) sizeBoard(entry.target, S.zoom);
  });
  const short = (text, limit) => text.length > limit ? text.slice(0,limit-1) + "…" : text;

  function render() {
    const h = window.keel;
    if (!h?.costOf) return;
    const whole = (S.sys ??= readSystem(h));
    const sys = focus(whole, featureIds(whole, S.feature));
    const ups = ((S.upsBy ??= {})[S.feature || "all"] ??= upgradesFor(sys));
    const profiles = h.PROFILES;
    S.profile ??= profiles.prod ? "prod" : Object.keys(profiles)[0];
    const p = profiles[S.profile];
    const ladder = (S.ladders ??= {})[`${S.profile}|${S.feature || "all"}`] ??= ladderFor(sys, ups, p);
    if (S.auto) { const c = configAt(ladder, S.rps); S.added = new Set(c.added); S.servers = c.servers; S.replicas = c.replicas; }
    const mods = modsFor(ups, S.added, S.servers, S.replicas);
    const prices = window.KEEL.config?.capacity?.monthlyUSD || {};
    const price = u => Number.isFinite(prices[u.id]) && prices[u.id] >= 0 ? prices[u.id] : null;
    const extras = ups.map(u => [u, u.count ? S[u.count] - (u.count === "servers" ? 1 : 0) : Number(S.added.has(u.id))]).filter(([,n]) => n > 0);
    const monthly = extras.reduce((v,[u,n]) => v + (price(u) || 0) * n, 0);
    const base = simulate(sys, p, S.rps, BASE());
    const r = simulate(sys, p, S.rps, mods);
    const { boxes, links } = (S.layout = layout(sys));
    const stepLabel = (st) => st.id === "scale" ? `Run ${st.n} API servers behind a load balancer` : st.id === "replica" ? `Add read replica ${st.n}`
      : st.id === "rethink" ? "Split the data and the busiest areas into their own services" : ups.find((u) => u.id === st.id)?.title;
    const isOn = (st) => st.id === "scale" ? S.servers >= st.n : st.id === "replica" ? S.replicas >= st.n : st.id === "rethink" ? false : S.added.has(st.id);
    const firstAt = {};
    for (const st of ladder) firstAt[st.id] ??= st.at;
    S.firstAt = firstAt;
    const next = ladder.find((st) => !isOn(st));
    const due = next && next.at <= S.rps;
    const nextHtml = !next ? "" : `<div class="plan ${due ? "bad" : ""}">
        <div class="sys-t" style="font-size:12px">${due ? "Needed now" : "Next step"}</div>
        <div class="next">${esc(stepLabel(next))}</div>
        <div class="sys-s">${due ? `At ${fmt(S.rps)} req/s the ${esc(next.why)} is the limit. This is the cheapest fix for it.` : `Not needed yet. Add it when traffic passes about <b>${fmt(next.at)} req/s</b>, when the ${esc(next.why)} gets close to full.`}</div>
        ${next.id !== "rethink" ? `<div class="up-f" style="margin:8px 0 0"><span></span><button class="btn" data-next="1">+ add this step</button></div>` : ""}
      </div>`;
    const pathHtml = `<details class="path"><summary>Growth path · ${ladder.length} steps as traffic grows</summary>
        ${groupSteps(ladder).map((g) => { const st = g[0], last = g[g.length - 1];
          const label = g.length > 1 ? (st.id === "scale" ? `Grow from ${st.n} to ${last.n} API servers` : `Grow from ${st.n} to ${last.n} read replicas`) : stepLabel(st);
          return `<div class="pstep ${isOn(last) ? "on" : st.at <= S.rps ? "due" : ""}"><span>${isOn(last) ? "✓" : isOn(st) ? "◐" : "○"}</span><span>${esc(label)}</span><b>${fmt(st.at)}${g.length > 1 ? "–" + fmt(last.at) : ""}/s</b></div>`; }).join("")}
      </details>`;
    S.next = next;
    const scenario = incident(sys, boxes, r);
    const active = scenario.target?.kind === "table" ? "db" : scenario.target?.kind === "handler" ? "api" : scenario.target?.id;
    const color = S.repaired ? C.warn : C.bad;
    S.packets = [];
    const focusBox = boxes.some(b => b.id === S.pick) ? S.pick : active;
    const connected = l => !focusBox || l[0] === focusBox || l[1] === focusBox;
    S.streams = links.map((l, i) => ({l, i})).filter(({l}) => connected(l));
    S.boxes = boxes; S.links = links; S.result = scenario.current || r;
    const W = Math.max(...boxes.map((b) => b.x + b.w)) + 40, H = Math.max(...boxes.map((b) => b.y + b.h)) + 40;
    const previous = $(".sys-port");
    const key = [S.feature, W, H].join("|");
    const keep = previous && key === S.layoutKey;
    const left = keep ? previous.scrollLeft : 0, top = keep ? previous.scrollTop : 0;
    if (!keep) S.zoom = "read";
    S.layoutKey = key;
    resizeBoard.disconnect();
    const at = Object.fromEntries(boxes.map((b) => [b.id, b]));
    const path = ([a, b]) => { const s = at[a], t = at[b]; const x1 = s.x + s.w, y1 = s.y + s.h / 2, x2 = t.x, y2 = t.y + t.h / 2, mx = (x1 + x2) / 2;
      return x2 > x1 ? `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` : `M${s.x + s.w / 2},${s.y + s.h} C${s.x + s.w / 2},${y2} ${t.x + t.w / 2},${y2} ${t.x + t.w / 2},${t.y}`; };
    $("#system").innerHTML = `
      <div class="sys-main">
        <div class="sys-head">
          <div><div class="sys-t">System design</div><div class="sys-s">${S.feature && S.feature !== "all" ? `Only <b>${esc(S.feature.replace(/^(area|ep):/, "").replace("ep:", ""))}</b>: its traffic and the parts of the backend it uses. ` : ""}${p.replicas ? esc(p.replicas)+" replicas · "+esc(p.cores)+" total cores per group · memory limit "+esc(p.memoryLimit || "unknown")+" per replica. " : "Inferred services."} Load is simulated across the selected endpoints. Dots are requests: green got an answer, red failed. Add an upgrade on the right to see what it changes.</div></div>
          <div class="sys-ctl">
            <div class="feat"><select id="sysfeature" title="simulate one part of the product on its own">${(() => { const o = featureOptions(whole);
              const opt = (v, l) => `<option value="${esc(v)}" ${(S.feature || "all") === v ? "selected" : ""}>${esc(l)}</option>`;
              return opt("all", "Whole system · all traffic")
                + `<optgroup label="Feature areas">${o.areas.map((g) => opt("area:" + g.name, `${g.name} · ${g.eps} endpoints · ${Math.round(g.share * 100)}% of traffic`)).join("")}</optgroup>`
                + (o.watched.length ? `<optgroup label="Watched flows">${o.watched.map((w) => opt("ep:" + w.ep.id, `★ ${w.name}`)).join("")}</optgroup>` : "")
                + `<optgroup label="All endpoints">${o.busiest.map((e) => opt("ep:" + e.id, e.name.replace(" /api/", " /"))).join("")}</optgroup>`; })()}</select>
              <button class="btn" data-trace="1" title="fly through the functions one request runs, in the 3D map">▶ Trace a request</button></div>
            <div class="seg">${Object.keys(profiles).map((k) => `<button data-sprof="${esc(k)}" class="${S.profile === k ? "on" : ""}">${esc(k)} server</button>`).join("")}</div>
            <label>Traffic <input type="range" id="sysrps" min="0" max="6" step="0.01" value="${Math.log10(S.rps)}"><b>${fmt(S.rps)} req/s</b></label>
          </div>
        </div>
        <div class="sys-board">
        <div class="sys-zoom"><span class="sys-hint">Scroll or drag · Click to inspect</span>
          <button data-zoom="out" aria-label="Zoom out">−</button><span class="sys-scale"></span><button data-zoom="in" aria-label="Zoom in">+</button>
          <button data-zoom="read">Readable</button><button data-zoom="fit">Fit all</button></div>
        <div class="sys-port" tabindex="0" aria-label="System diagram">
        <svg class="sys-svg" viewBox="0 0 ${W} ${H}">
          <defs><pattern id="sysgrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="rgba(125,255,168,.05)"/></pattern></defs>
          <rect width="${W}" height="${H}" fill="url(#sysgrid)"/>
          ${links.map((l, i) => `<path id="sl${i}" d="${path(l)}" fill="none" stroke="${C.edge}" opacity="${connected(l) ? (links.length > 30 && !focusBox ? 0.35 : 1) : 0.09}" stroke-width="1.4" ${l[2] === "ext" || l[2] === "job" ? 'stroke-dasharray="4 4"' : ""}/>`).join("")}
          <g id="syspk"></g>
          ${boxes.map((b) => { const u = boxLoad(b, r); const col = b.kind === "client" ? C.ok : tone(u);
            return `<g class="sbox ${S.pick === b.id ? "picked" : ""}" role="button" tabindex="0" aria-label="${esc(b.title)}: show what it does" data-box="${esc(b.id)}" transform="translate(${b.x},${b.y})"><rect width="${b.w}" height="${b.h}" rx="6" fill="rgba(10,20,17,.92)" stroke="${active === b.id ? color : col}" stroke-width="${active === b.id ? 3 : 1}"/>
              <title>${esc(b.title)} · ${esc(b.sub)}</title><text x="12" y="22" class="sb-t">${esc(short(b.title,18))}</text><text x="12" y="39" class="sb-s">${active === b.id ? (S.repaired ? "Fix simulated" : "Simulated outage") : esc(short(b.sub,21))}</text>
              ${b.kind === "client" ? "" : `<rect x="12" y="52" width="${b.w - 64}" height="7" rx="2" fill="rgba(125,255,168,.08)"/><rect x="12" y="52" width="${Math.min(1, u) * (b.w - 64)}" height="7" rx="2" fill="${col}"/>
              <text x="${b.w - 12}" y="59" text-anchor="end" class="sb-v" fill="${col}">${b.kind === "ext" ? fmt(r.load.ext) + "/s" : u >= 2 ? fmt(u) + "× over" : Math.round(u * 100) + "%"}</text>`}</g>`; }).join("")}
        </svg></div>
        </div>
        <div class="sys-foot">
          <div><span>Load limit</span><b>${fmt(r.cap)} req/s</b>${S.added.size ? `<i style="color:${r.cap > base.cap ? C.ok : C.dim}">was ${fmt(base.cap)}</i>` : ""}</div>
          <div><span>Capacity limit</span><b style="color:${tone(r.worst)}">${r.bottleneck}</b></div>
          <div><span>At ${fmt(S.rps)} req/s</span><b style="color:${S.result.fail ? C.bad : C.ok}">${S.result.fail ? (S.result.fail * 100).toFixed(1) + "% failed" : "all answered"}</b></div>
          <div><span>Base latency</span><b>${r.lat >= 1000 ? (r.lat / 1000).toFixed(1) + " s" : Math.round(r.lat) + " ms"}</b></div>
        </div>
      </div>
      <div class="sys-side">${aboutHtml(S.pick, sys, boxes)}${scenario.html}
        <label class="auto"><input type="checkbox" id="sysauto" ${S.auto ? "checked" : ""}> <b>Auto</b> add each upgrade when traffic needs it</label>
        ${extras.length && Object.keys(prices).length ? `<p>Added cost · $${monthly.toFixed(2)}/month ${extras.some(([u]) => price(u) === null) ? "(partial, missing prices)" : ""}</p>` : ""}
        ${nextHtml}${pathHtml}
        <div class="sys-t" style="font-size:13px">Upgrades</div>
        <div class="sys-s" style="margin-bottom:10px">Suggested from what the map found, cheapest first. Add one to see the effect. <b>code</b> is engineering time only; $ to $$$ is rough running cost.</div>
        ${ups.map((u) => { const alone = simulate(sys, p, S.rps, u.count === "servers" ? modsFor(ups, new Set(), 2, 0) : u.count === "replicas" ? modsFor(ups, new Set(), 1, 1) : u.apply(BASE()));
          const on = u.count ? S[u.count] > (u.count === "servers" ? 1 : 0) : S.added.has(u.id);
          return `<div class="up ${on ? "on" : ""}" data-up="${u.id}"><div class="up-h"><span class="up-i">${u.icon}</span><b>${esc(u.title)}</b><span class="up-c">${price(u) === null ? u.cost : "$"+price(u)+"/mo"}</span></div>
            <div class="up-w">${esc(u.why)}${S.firstAt?.[u.id] ? `<span class="when">needed from about ${fmt(S.firstAt[u.id])} req/s</span>` : `<span class="when">not on the growth path for this server</span>`}</div><div class="up-f"><span>alone: ${fmt(base.cap)} → <b style="color:${alone.cap > base.cap * 1.2 ? C.ok : C.dim}">${fmt(alone.cap)}</b> req/s</span><button class="btn ${on ? "on" : ""}">${on ? (u.count ? `✓ ${S[u.count]}` : "✓ added") : "+ add"}</button></div></div>`; }).join("")}
        <div class="sys-s" style="margin-top:10px">Estimates from the code's shape and the server sizes in <code>keel.json → capacity</code>, not measurements. Confirm with a load test before you spend money.</div>
      </div>`;
    const port = $(".sys-port");
    sizeBoard(port, S.zoom);
    port.scrollTo(left, top);
    resizeBoard.observe(port);
    S.paths = links.map((_, i) => $(`#sl${i}`));
  }

  // moving dots: one stream per link, the rate follows traffic, red share follows the failure rate
  function tick() {
    S.raf = requestAnimationFrame(tick);
    const g = $("#syspk");
    if (!g || !S.paths?.length || document.body.dataset.view !== "system") return;
    const r = S.result;
    const spawn = Math.min(1.5, 0.08 + Math.log10(1 + S.rps) * 0.12);
    S.streams.forEach(({l, i}) => {
      if (Math.random() < spawn * Math.min(1, 12 / S.streams.length) * (l[2] === "req" ? 1 : 0.5)) S.packets.push({ i, t: 0, bad: Math.random() < r.fail, speed: 0.006 + Math.random() * 0.006 });
    });
    if (S.packets.length > 400) S.packets.splice(0, S.packets.length - 400);
    let out = "";
    S.packets = S.packets.filter((pk) => {
      pk.t += pk.speed;
      const el = S.paths[pk.i];
      if (!el || pk.t >= 1) return false;
      if (pk.bad && pk.t > 0.8) return false;  // failed requests die before they arrive
      const pt = el.getPointAtLength(pk.t * el.getTotalLength());
      out += `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="2.6" fill="${pk.bad ? C.bad : C.ok}"/>`;
      return true;
    });
    g.innerHTML = out;
  }

  function mount() {
    if (!S.mounted) {
      S.mounted = true;
      const box = $("#system");
      box.addEventListener("keydown", e => {
        if (e.target.matches("[data-box]") && ["Enter", " "].includes(e.key)) {
          e.preventDefault();
          e.target.dispatchEvent(new MouseEvent("click", {bubbles:true}));
        }
      });
      box.addEventListener("wheel", (e) => {
        const port = e.target.closest(".sys-port");
        if (!port || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        zoomBoard(port, Math.exp(-e.deltaY * 0.008), e);
      }, { passive: false });
      box.addEventListener("pointerdown", e => {
        const port = e.target.closest(".sys-port");
        if (!port || e.button !== 0 || e.pointerType === "touch") return;
        const left = port.scrollLeft, top = port.scrollTop;
        const move = ev => {
          const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
          if (Math.abs(dx) + Math.abs(dy) < 4) return;
          S.dragged = true;
          port.scrollTo(left - dx, top - dy);
        };
        const up = () => {
          removeEventListener("pointermove", move);
          removeEventListener("pointerup", up);
          removeEventListener("pointercancel", up);
          setTimeout(() => S.dragged = false, 0);
        };
        addEventListener("pointermove", move);
        addEventListener("pointerup", up);
        addEventListener("pointercancel", up);
      });
      box.addEventListener("dblclick", (e) => {
        const b = e.target.closest("[data-box]");
        if (!b || !window.keelAtlas) return;
        const id = b.dataset.box, proc = S.layout?.boxes?.find((x) => x.id === id)?.process;
        window.keel.applyView("map");
        window.keelAtlas.openPart(id, proc);
      });
      box.addEventListener("click", (e) => {
        const zoom = e.target.closest("[data-zoom]");
        if (zoom) {
          const port = $(".sys-port"), mode = zoom.dataset.zoom;
          if (mode === "fit" || mode === "read") {
            S.zoom = mode;
            sizeBoard(port, mode);
            port.scrollTo(0,0);
          } else zoomBoard(port, mode === "in" ? 1.25 : 0.8);
          return;
        }
        if (S.dragged) { S.dragged = false; return; }
        const box = e.target.closest("[data-box]");
        if (box) { S.pick = S.pick === box.dataset.box ? "" : box.dataset.box; render(); return; }
        const pick = e.target.closest("[data-pick]");
        if (pick) { S.pick = pick.dataset.pick; render(); return; }
        const u = e.target.closest("[data-unit]");
        if (u) { window.keel.applyView("map"); window.keelAtlas?.reveal(u.dataset.unit); window.keel.select(u.dataset.unit, { fly: false }); return; }
        const om = e.target.closest("[data-open-map]");
        if (om) { const proc = S.layout?.boxes?.find((x) => x.id === om.dataset.openMap)?.process; window.keel.applyView("map"); window.keelAtlas?.openPart(om.dataset.openMap, proc); return; }
        const component = e.target.closest("[data-fault-go]");
        if (component || e.target.closest("[data-reset]")) {
          S.fault = component?.dataset.faultGo || "";
          S.repaired = false;
          render(); return;
        }
        if (e.target.closest("[data-repair]")) { S.repaired = !S.repaired; render(); return; }
        const unit = e.target.closest("[data-inspect]");
        if (unit) { window.keel.applyView("3d"); window.keel.select(unit.dataset.inspect, {fly:true}); return; }
        const up = e.target.closest("[data-up]");
        if (up) {
          const id = up.dataset.up;
          S.auto = false;
          if (id === "scale") S.servers = S.servers > 1 ? 1 : 2;
          else if (id === "replica") S.replicas = S.replicas ? 0 : 1;
          else S.added.has(id) ? S.added.delete(id) : S.added.add(id);
          render();
        }
        if (e.target.closest("[data-next]") && S.next) {
          const st = S.next; S.auto = false;
          if (st.id === "scale") S.servers = st.n; else if (st.id === "replica") S.replicas = st.n; else S.added.add(st.id);
          render();
        }
        if (e.target.closest("[data-trace]")) {
          const ids = featureIds(S.sys, S.feature);
          const pick = [...focus(S.sys, ids).costs].sort((a, b) => b.w - a.w)[0]?.e;
          if (pick) { window.keel.applyView("3d"); setTimeout(() => { window.keel.select(pick.id, { fly: true }); window.keel.startTour(); }, 900); }
          return;
        }
        const pr = e.target.closest("[data-sprof]");
        if (pr) { S.profile = pr.dataset.sprof; render(); }
      });
      box.addEventListener("change", (e) => {
        if (["fault", "severity", "recovery", "spare"].includes(e.target.id)) {
          const key = e.target.id;
          S[key] = key === "fault" ? e.target.value : Number(e.target.value);
          if (key === "fault") S.repaired = false;
          render();
          document.getElementById(key)?.focus({preventScroll:true});
          return;
        }
        if (e.target.id === "sysfeature") { S.repaired = false; S.feature = e.target.value; S.added = new Set(); S.servers = 1; S.replicas = 0; S.packets = []; render(); return; } if (e.target.id === "sysauto") { S.auto = e.target.checked; if (!S.auto) { S.added = new Set(); S.servers = 1; S.replicas = 0; } render(); } });
      box.addEventListener("input", (e) => { if (e.target.id === "sysrps") { S.rps = Math.round(10 ** +e.target.value * 10) / 10; clearTimeout(S.t); S.t = setTimeout(render, 60); } });
      tick();
    }
    render();
  }
  const params = new URLSearchParams(location.search);
  if (params.has("simulate")) {
    const feature = params.get("feature");
    S.feature = feature && /^(area|ep):/.test(feature) ? feature : "all";
    S.fault = params.get("simulate");
  }
  window.keelSystem = { mount, simulate, readSystem, upgradesFor };
})();
// opened straight into this view: app.js ran first, so mount now
if (document.body.dataset.view === "system") window.keelSystem.mount();
