/* keel System view: the codebase as a system design, boxes for each running part, with simulated traffic between them.
   Every box and every suggestion comes from the map (endpoints, tables, jobs, outside services and findings).
   Capacity numbers are estimates from the code's shape and the server sizes in keel.json → capacity, never measurements. */
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (x) => (x >= 1e4 ? Math.round(x / 1e3) + "k" : x >= 1000 ? (x / 1e3).toFixed(1) + "k" : x >= 10 ? Math.round(x) : x.toFixed(1));
  // colours come from the design tokens in workspace.css
  const tok = (n) => getComputedStyle(document.body).getPropertyValue(n).trim();
  const C = {};
  const readTokens = () => Object.assign(C, { ok: tok("--ok"), warn: tok("--warn"), bad: tok("--bad"), dim: tok("--text-3"), edge: tok("--border-strong"),
    card: tok("--card"), grid: tok("--border"), track: tok("--surface-3"), f: [1, 2, 3, 4, 5, 6].map((i) => tok("--f" + i)), light: document.body.classList.contains("theme") });
  readTokens();
  let lastTheme = document.body.classList.contains("theme");
  new MutationObserver(() => {
    const light = document.body.classList.contains("theme");
    if (light === lastTheme) return;
    lastTheme = light;
    if (document.body.dataset.view === "system" && $("#system .sys-main")) render();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  const tone = (u) => (u > 1 ? C.bad : u > 0.7 ? C.warn : C.ok);

  // ------------------------------------------------------------ the system, read from the map
  function readSystem(h) {
    const G = window.KEEL;
    const nodes = G.nodes;
    const kinds = (k) => nodes.filter((n) => n.kind === k);
    const httpIn = new Map();
    for (const e of G.edges) if (e.kind === "http") httpIn.set(e.target, (httpIn.get(e.target) || 0) + 1);
    const eps = kinds("endpoint").filter((e) => e.mounted !== false);  // a route file nothing mounts serves no traffic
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
    // Redis and other key-value stores are their own box, not database tables
    const tables = kinds("table").filter((t) => !t.store), stores = kinds("table").filter((t) => t.store);
    const outside = kinds("external");
    return {
      apps: apps.length ? apps : kinds("page").length ? ["app"] : [], eps, costs, stores,
      tables, jobs: kinds("job"),
      externals: outside.filter((x) => !x.internal).sort((a, b) => Number(!!a.unresolved) - Number(!!b.unresolved)),
      internals: outside.filter((x) => x.internal),
      gateways: (G.gateways || []).filter((g) => g.routes?.length), infra: G.infra || {},
      hotReads: tables.slice().sort((a, b) => (reads.get(b.id) || 0) - (reads.get(a.id) || 0)).slice(0, 3).map((t) => t.name),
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
      tables, externals: used((c) => c.ext).filter((x) => !x.internal), internals: used((c) => c.ext).filter((x) => x.internal),
      stores: used((c) => c.stores || []), jobs: costs.some((x) => x.c.jobs) ? sys.jobs : [],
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
    const ext = sys.externals.filter((x) => x.name !== "HTTP" && !x.unresolved).map((x) => x.name);
    const busiest = sys.groups[0], base = baseCfg(), infra = sys.infra;
    const store = cacheName(sys);
    return [
      sys.loops.length && { id: "batch", icon: "⚡", title: "Fetch lists in one query", cost: "code", why: `${sys.loops.length} place${sys.loops.length > 1 ? "s" : ""} ask the database once per item (${sys.loops.slice(0, 2).map((f) => f.node.split(".").pop()).join(", ")}).`, apply: (m) => ({ ...m, loopFactor: 1 }) },
      sys.tables.length && (store
        ? { id: "cache", icon: "◇", title: `Cache hot reads in the ${store} you already have`, cost: "code", inPlace: `${store} already runs here`, why: `The most-read tables are ${sys.hotReads.join(", ")}. Keeping them in ${store} takes most reads off the database, with no new server to run.`, apply: (m) => ({ ...m, cacheHit: 0.7 }), box: "cache" }
        : { id: "cache", icon: "◇", title: "Add a cache (Redis) for hot reads", cost: "$", why: `The most-read tables are ${sys.hotReads.join(", ")}. Caching them takes most reads off the database.`, apply: (m) => ({ ...m, cacheHit: 0.7 }), box: "cache" }),
      sys.tables.length && { id: "replica", icon: "⧉", title: base.replicas ? "Add another database read replica" : "Add a database read replica", cost: "$$", count: "replicas",
        inPlace: base.replicas ? `${base.replicas} read cop${base.replicas > 1 ? "ies" : "y"} in place` : "", why: "Reads go to a copy of the database, so writes keep the main one to themselves.", apply: (m) => m },
      ext.length && { id: "queue", icon: "⇢", title: `Move ${ext.slice(0, 2).join(" and ")} calls to ${sys.jobs.length ? "the background workers you already run" : "background workers"}`, cost: "code", why: "People stop waiting on outside companies, and a slow outside service no longer ties up the API's threads.", apply: (m) => ({ ...m, extInline: 0 }), box: "workers" },
      { id: "scale", icon: "▣", title: infra.loadBalancer ? "Add one more API server behind your load balancer" : "Run a second API server behind a load balancer", cost: "$$", count: "servers",
        inPlace: infra.loadBalancer ? `load balancer in place · ${base.servers} server${base.servers > 1 ? "s" : ""}` : "", why: "More CPU and threads. Needs the API to keep no state in memory between requests.", apply: (m) => m },
      busiest && sys.groups.length > 2 && { id: "split", icon: "◈", title: `Split "${busiest.name}" into its own service`, cost: "$$$", why: `It takes about ${Math.round(busiest.share * 100)}% of traffic (${busiest.eps} endpoints). On its own it can scale without the rest, and a spike there stops slowing everything else down.`, apply: (m) => ({ ...m, instances: m.instances * (1 + busiest.share) }), box: "split" },
      { id: "fast", icon: "⚙", title: "Rewrite the hottest CPU path in Go or Rust", cost: "$$$", why: "Only worth it when CPU is the limit: compiled code does the same work with a fraction of the CPU. Usually the last step, after the cheaper fixes.", apply: (m) => ({ ...m, cpuFactor: m.cpuFactor * 0.35 }) },
    ].filter(Boolean);
  }

  // ------------------------------------------------------------ simulate the whole system at a traffic level
  function simulate(sys, p, rps, mods) {
    let cpu = 0, q = 0, ext = 0, lat = 0, kv = 0;
    for (const { w, c } of sys.costs) {
      kv += w * (c.kv || 0);
      const loopQ = c.loops.length * (mods.loopFactor ?? p.itemsPerList);
      const qq = c.db + loopQ;
      const cc = (1.2 + 0.12 * c.units + 0.08 * qq + 0.02 * p.itemsPerList * c.unbounded.length) * mods.cpuFactor;
      const ee = c.ext.length * mods.extInline;
      cpu += w * cc; q += w * qq; ext += w * c.ext.length; lat += w * (cc + qq * p.dbMs + ee * p.externalMs);
    }
    const dbQ = q * (1 - (mods.cacheHit || 0) * 0.8);  // the cache serves most reads
    // a size from --infra already counts every replica of that workload: the load balancer's servers are in it
    const inst = mods.instances / (p.replicas ? baseCfg().servers : 1);
    const load = {
      api: (rps * cpu) / (p.cores * 1000 * inst),
      threads: (rps * lat) / (p.workers * p.threads * 1000 * inst),
      db: (rps * dbQ * p.dbMs) / (p.dbPool * 1000 * mods.dbScale),
      cache: (rps * (kv + (mods.cacheHit ? q * 0.8 : 0))) / (50000 * (window.KEEL.infra?.cache?.nodes || 1)),
      workers: mods.extInline ? 0.05 : Math.min(2, (rps * ext * p.externalMs) / (p.workers * p.threads * 1000)),
      ext: rps * ext,
    };
    const worst = Math.max(load.api, load.threads, load.db);
    const bottleneck = worst === load.db ? "database" : worst === load.api ? "API CPU" : "API threads";
    return { load, worst, bottleneck, kind: bottleneck, cap: rps / Math.max(worst, 1e-9), fail: worst > 1 ? 1 - 1 / worst : 0, lat };
  }
  // what is already running, from keel.json → infra or --infra: servers behind the load balancer, read copies of the database
  function baseCfg() {
    const infra = window.KEEL.infra || {};
    return { servers: Math.max(1, Math.round(infra.loadBalancer?.targets || 1)), replicas: Math.max(0, Math.round((infra.database?.replicas || 1) - 1)) };
  }
  const title = (s) => String(s || "").replace(/^./, (c) => c.toUpperCase());
  function cacheName(sys) {
    const k = sys.infra?.cache?.kind;
    return k && k !== "cache" ? title(k) : sys.stores.length ? sys.stores[0].name || "Redis" : sys.infra?.cache ? "Redis" : "";
  }
  // the size one server runs at: its own (keel.json → capacity.profiles.X.server, or --infra), or the chosen one for all
  function profileOf(server, prof) {
    const h = window.keel, P = h.PROFILES;
    const k = prof === "@servers" ? (h.profileFor(server) || h.DEFAULT_PROFILE) : prof;
    const name = P[k] ? k : h.DEFAULT_PROFILE in P ? h.DEFAULT_PROFILE : Object.keys(P)[0];
    const pool = window.KEEL.infra?.database?.poolPerProcess;
    const own = window.KEEL.config?.capacity?.profiles?.[name]?.dbPool;
    return { ...P[name], name, ...(pool && !own ? { dbPool: pool * P[name].workers } : {}) };
  }
  // every server is its own group of processes with its own CPU: split the traffic by each server's endpoints,
  // load each server at its own size, and the system's limit is the first server (or pool) to fill up
  function simulateAll(sys, prof, rps, mods) {
    const by = new Map();
    for (const x of sys.costs) { const k = srvOf(x.e); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    const per = new Map(), load = { api: 0, threads: 0, db: 0, cache: 0, workers: 0, ext: 0 };
    let cap = Infinity, worst = 0, fail = 0, lat = 0, kind = "API CPU", where = "";
    for (const [k, xs] of by) {
      const share = xs.reduce((a, x) => a + x.w, 0);
      if (!share) continue;
      const r = simulate({ ...sys, costs: xs.map((x) => ({ ...x, w: x.w / share })) }, profileOf(k, prof), rps * share, mods);
      per.set(k, { ...r, share });
      cap = Math.min(cap, r.cap / share); fail += share * r.fail; lat += share * r.lat;
      if (r.worst >= worst) { worst = r.worst; kind = r.kind; where = k; }
      for (const key in load) load[key] = key === "ext" || key === "cache" ? load[key] + r.load[key] : Math.max(load[key], r.load[key]);
    }
    if (!by.size) return { ...simulate(sys, profileOf("API", prof), rps, mods), per };
    const label = by.size > 1 && kind !== "database" ? `${kind} of ${where.split("/").slice(-2).join("/")}` : kind;
    return { load, worst, kind, bottleneck: label, where, cap, fail, lat, per };
  }

  // ------------------------------------------------------------ drawing
  const S = { rps: 100, profile: null, added: new Set(), servers: null, replicas: null, packets: [], raf: 0, mounted: false };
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
  function ladderFor(sys, ups, prof) {
    const has = new Set(ups.map((u) => u.id));
    const cfg = { added: new Set(), ...baseCfg() };
    const steps = [];
    for (let i = 0; i < 120; i++) {
      const cap = simulateAll(sys, prof, 1, modsFor(ups, cfg.added, cfg.servers, cfg.replicas)).cap;
      const at = cap * 0.8;
      if (at > 2e6) break;
      const r = simulateAll(sys, prof, at, modsFor(ups, cfg.added, cfg.servers, cfg.replicas));
      let step = null;
      const want = (id) => has.has(id) && !cfg.added.has(id);
      if (r.kind === "database") {
        if (want("batch")) step = { id: "batch" };
        else if (want("cache")) step = { id: "cache" };
        else if (cfg.replicas < 8) step = { id: "replica", n: cfg.replicas + 1 };
      } else {
        if (r.kind === "API threads" && want("queue")) step = { id: "queue" };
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
    let cfg = { added: new Set(), ...baseCfg() };
    for (const st of ladder) if (st.at <= rps && st.cfg) cfg = st.cfg;
    return cfg;
  }
  // servers can be plain names or {name, kind}; front ends (Angular, React…) are clients, not API processes
  const FRONT = new Set(["angular", "react", "vue", "next", "svelte", "nuxt"]);
  const srvOf = (e) => e.server || e.servers?.[0] || e.repo || "API";
  const serverNames = () => (window.KEEL.servers || []).filter((x) => !FRONT.has(x?.kind)).map((x) => (typeof x === "string" ? x : x?.name)).filter(Boolean);
  const fmtMs = (x) => (x >= 1000 ? (x / 1000).toFixed(x % 1000 ? 1 : 0) + " s" : Math.round(x) + " ms");
  const sizeLabel = (k) => window.keel.profileLabel ? window.keel.profileLabel(k) : k;
  // which servers call each outside or internal service
  function callerServers() {
    if (S.extCallers) return S.extCallers;
    const by = new Map(window.KEEL.nodes.map((n) => [n.id, n])), out = new Map();
    for (const e of window.KEEL.edges) if (e.kind === "external") {
      if (!out.has(e.target)) out.set(e.target, new Set());
      for (const s of by.get(e.source)?.servers || []) out.get(e.target).add(s);
    }
    return (S.extCallers = out);
  }
  function serviceIcon(b) {
    const glyphs={
      client:"M3 4h18v13H3zM8 21h8m-4 0v-4",
      db:"M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
      cache:"M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5",
      queue:"M2 7h5v10H2zM10 7h5v10h-5zM18 7h4v10h-4z",
      ext:"M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18",
      api:"M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1"
    };
    const type=b.id==="replica"?"db":b.id==="queue"?"queue":b.kind;
    const tint=({db:C.f[4],client:C.f[1],cache:C.f[3],ext:C.warn,queue:C.bad})[type]||C.f[2];
    return `<g transform="translate(12 9) scale(.78)"><path d="${glyphs[type]||glyphs.api}" stroke="${tint}" stroke-width="1.8" stroke-linejoin="round" fill="none"/></g>`;
  }
  function layout(sys) {
    const boxes = [];
    const add = (id, x, y, title, sub, kind = "", extra = {}) => { const b = { id, x, y, w: 170, h: 78, title, sub, kind, ...extra }; boxes.push(b); return b; };
    const appsY = 120, mid = 260, infra = sys.infra, base = baseCfg(), whole = !S.feature || S.feature === "all";
    const appsShown = sys.apps.length > 5 ? sys.apps.slice(0, 4) : sys.apps;
    appsShown.forEach((a, i) => add(`app:${a}`, 40, appsY + i * 110, a === "app" ? "Front end" : `${a} app`, "people click here", "client"));
    if (appsShown.length < sys.apps.length) add("app:more", 40, appsY + appsShown.length * 110, `+${sys.apps.length - appsShown.length} more apps`, "double-click to open", "client");
    if (!sys.apps.length) add("app:clients", 40, mid, "Callers", "scripts, other services", "client");
    // in front of the servers, in request order: load balancer → proxy → gateway
    let x = 250;
    const front = [];
    if (infra.loadBalancer || S.servers > 1 || S.added.has("split")) {
      const kind = infra.loadBalancer?.kind;
      add("lb", x, mid, "Load balancer", infra.loadBalancer ? `${kind && kind !== "loadBalancer" ? kind + " · " : ""}in place` : "spreads requests", "lb");
      front.push("lb"); x += 210;
    }
    if (infra.proxy) {
      const kind = infra.proxy.kind && infra.proxy.kind !== "proxy" ? title(infra.proxy.kind) + " proxy" : "Proxy";
      add("proxy", x, mid, kind, infra.proxy.timeoutMs ? `timeout ${fmtMs(infra.proxy.timeoutMs)}` : "in front of the servers", "lb");
      front.push("proxy"); x += 210;
    }
    const all = [...new Set([...sys.eps.map((e) => srvOf(e)), ...(whole ? serverNames() : [])])];
    const behind = new Map();
    for (const g of sys.gateways) for (const r of g.routes) if (r.to) behind.set(r.to, g.server);
    const gws = sys.gateways.filter((g) => whole || all.includes(g.server) || g.routes.some((r) => all.includes(r.to)));
    gws.forEach((g, i) => {
      const covers = g.routes.map((r) => r.to).filter(Boolean);
      add("gw" + i, x, mid - 50 + 102 * i, "Gateway", `${g.server.split("/").pop()} · ${g.routes.length} route${g.routes.length > 1 ? "s" : ""}`, "api", { process: g.server, gateway: g, covers });
    });
    if (gws.length) x += 210;
    const processes = all.filter((p) => !gws.some((g) => g.server === p));
    if (!processes.length && !gws.length) processes.push("API");
    const apiX = Math.max(x, 300);
    const apiId = (i) => (i === 0 ? "api" : "api" + i);
    const sized = S.profile === "@servers";
    processes.forEach((name, i) => {
      const count = sys.eps.filter((e) => srvOf(e) === name).length;
      const size = sized ? " · " + sizeLabel(profileOf(name, S.profile).name) : "";
      add(apiId(i), apiX, mid - 50 + 102 * i, (name === "API" ? "API server" : name) + (S.servers > 1 ? " ×" + S.servers : ""), count + " endpoints" + size, "api", { process: name });
    });
    // the team's own services reached through a config key (keel.json → externals.X.internal)
    sys.internals.forEach((n, i) => add(`int:${n.name}`, apiX, mid - 50 + 102 * (processes.length + i), n.name, `our service${n.configKey ? " · " + n.configKey : ""}`, "int", { node: n.id }));
    if (S.added.has("split")) add("svc", apiX, mid - 50 + 102 * (processes.length + sys.internals.length), (sys.groups[0]?.name || "API").slice(-14) + " service", "split out", "api");
    const dataX = apiX + 260;
    const store = cacheName(sys);
    if (store || S.added.has("cache")) add("cache", dataX, mid - 160, store || "Cache (Redis)", S.added.has("cache") ? `hot: ${sys.hotReads.slice(0, 2).join(", ")}` : "cache & queue store", "cache");
    const dbKind = infra.database?.kind && infra.database.kind !== "database" ? " · " + infra.database.kind : "";
    if (sys.tables.length) add("db", dataX, mid - 50, "Database" + dbKind, `${sys.tables.length} tables${infra.database?.replicas > 1 ? ` · ${infra.database.replicas} nodes` : ""}`, "db");
    if (S.replicas) add("replica", dataX, mid + 60, S.replicas > 1 ? `Read replicas ×${S.replicas}` : "Read replica", S.replicas <= base.replicas ? "in place" : "copies for reads", "db");
    const queued = sys.jobs.length || S.added.has("queue");
    if (queued) add("workers", dataX, mid + (S.replicas ? 170 : 80), "Queue + workers", `${sys.jobs.length + (S.added.has("queue") ? 1 : 0)} kinds of background job`, "workers");
    // big systems: show the 6 busiest outside services, the rest as one box you can open in the Map
    const extShown = sys.externals.length > 7 ? sys.externals.slice(0, 6) : sys.externals;
    extShown.forEach((n, i) => add(`ext:${n.name}`, dataX + 250, 60 + i * 95, n.name, n.unresolved ? "host not known" : n.configKey ? `outside · ${n.configKey}` : "outside company", "ext", { node: n.id }));
    if (extShown.length < sys.externals.length) add("ext:more", dataX + 250, 60 + extShown.length * 95, `+${sys.externals.length - extShown.length} more`, "double-click to open", "ext");
    const links = [];
    const ids = new Set(boxes.map((b) => b.id));
    const at = (name) => { const i = processes.indexOf(name); return i >= 0 ? apiId(i) : null; };
    const apis = boxes.filter((b) => b.kind === "api" && !b.gateway).map((b) => b.id);
    const lookup = new Map(window.KEEL.nodes.map((n) => [n.id, n]));
    for (const edge of window.KEEL.edges) {
      if (edge.kind !== "http") continue;
      const target = lookup.get(edge.target);
      const dest = at(target ? srvOf(target) : "API");
      for (const server of lookup.get(edge.source)?.servers || []) {
        const src = at(server);
        if (src && dest && src !== dest && !links.some((l) => l[0] === src && l[1] === dest)) links.push([src, dest, "req"]);
      }
    }
    // what the front parts hand requests to: each gateway, and every server no gateway sits in front of
    const served = [...boxes.filter((b) => b.gateway).map((b) => b.id), ...processes.filter((p) => !behind.has(p) || !gws.some((g) => g.server === behind.get(p))).map(at)];
    const firstHop = front.length ? [front[0]] : served;
    for (const b of boxes.filter((x) => x.kind === "client")) for (const t of firstHop) links.push([b.id, t, "req"]);
    for (let i = 0; i + 1 < front.length; i++) links.push([front[i], front[i + 1], "req"]);
    if (front.length) for (const t of served) links.push([front.at(-1), t, "req"]);
    for (const b of boxes.filter((x) => x.gateway)) for (const to of b.covers) if (at(to)) links.push([b.id, at(to), "req"]);
    for (const a of apis) {
      if (ids.has("cache")) links.push([a, "cache", "read"]);
      if (ids.has("db")) links.push([a, "db", "query"]);
      if (ids.has("replica")) links.push([a, "replica", "read"]);
      if (ids.has("workers")) links.push([a, "workers", "job"]);
    }
    // each outside or internal service is linked from the servers whose code calls it
    const callers = callerServers();
    for (const b of boxes.filter((x) => x.kind === "ext" || x.kind === "int")) {
      const from = b.id === "ext:more" ? new Set(sys.externals.slice(6).flatMap((n) => [...(callers.get(n.id) || [])])) : callers.get(b.node) || new Set();
      const srcs = S.added.has("queue") && b.kind === "ext" ? ["workers"] : [...from].map(at).filter(Boolean);
      for (const a of srcs.length ? srcs : apis) links.push([a, b.id, "ext"]);
    }
    if (!S.added.has("queue") && ids.has("workers")) for (const b of boxes.filter((x) => x.kind === "ext").slice(0, 1)) links.push(["workers", b.id, "ext"]);
    // Start each long column near the top so the first viewport shows useful routes.
    if (processes.length + gws.length > 5) {
      const starts = new Map();
      for (const b of boxes) starts.set(b.x, Math.min(starts.get(b.x) ?? Infinity, b.y));
      for (const b of boxes) b.y += 32 - starts.get(b.x);
    }
    const minY=Math.min(...boxes.map(b=>b.y));
    for(const box of boxes){box.x*=1.18;box.y=70+(box.y-minY)*1.12;box.w+=34;}
    // Lanes, left to right in request order: who calls, what sits in front, our services, where data lives, outside.
    const laneOf = (b) => b.kind === "client" ? 0 : b.kind === "lb" || b.gateway ? 1 : b.kind === "api" || b.kind === "int" ? 2 : b.kind === "ext" ? 4 : 3;
    const lanes = [["Clients", "who calls"], ["Edge", "in front"], ["Services", "our code"], ["Data", "stored state"], ["Outside", "other companies"]]
      .map(([name, about], i) => { const inLane = boxes.filter((b) => laneOf(b) === i); if (!inLane.length) return null;
        return { name, about, i, x: Math.min(...inLane.map((b) => b.x)) - 18, r: Math.max(...inLane.map((b) => b.x + b.w)) + 18 }; }).filter(Boolean);
    return { boxes, lanes, links: links.filter((l) => ids.has(l[0]) && ids.has(l[1])) };
  }
  function boxLoad(b, r) {
    if (b.kind === "api") {
      const own = r.per?.get(b.process);
      if (own) return Math.max(own.load.api, own.load.threads);
      if (b.gateway) return Math.max(0, ...b.covers.map((s) => r.per?.get(s)?.share || 0)) * r.load.api * 0.1;  // a proxy only forwards
      return Math.max(r.load.api, r.load.threads);
    }
    return b.kind === "db" ? r.load.db : b.kind === "cache" ? r.load.cache : b.kind === "workers" ? r.load.workers
      : b.kind === "lb" ? r.load.api * 0.1 : b.kind === "ext" || b.kind === "int" ? Math.min(1, r.load.ext / 2000) : 0;
  }

  const F = window.keelFailures;
  Object.assign(S, {severity: 100, recovery: 90, repaired: false});
  function scenarios(sys, boxes) {
    const ids = list => list.map(n => n.id);
    const targets = boxes.map(b => {
      let kind = b.id === "replica" ? "replica" : b.kind === "int" ? "ext" : b.kind;
      let nodes = sys.eps;
      if (b.id === "svc") nodes = sys.eps.filter(e => sys.groups[0].ids.includes(e.id));
      else if (b.gateway) nodes = sys.eps.filter(e => srvOf(e) === b.process || b.covers.includes(srvOf(e)));
      else if (kind === "api") nodes = sys.eps.filter(e => srvOf(e) === b.process);
      if (["db", "replica", "cache"].includes(kind)) nodes = b.id === "cache" && sys.stores.length ? sys.stores : sys.tables;
      if (b.kind === "int") nodes = sys.internals.filter(n => n.id === b.node);
      if (kind === "workers") nodes = sys.jobs;
      if (b.kind === "ext") nodes = b.id === "ext:more" ? sys.externals.slice(6) : sys.externals.filter(n => n.name === b.title);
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
    return {target, current, before, after, html:menu+`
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
    if (b.gateway) {
      const routes = b.gateway.routes;
      what = `Takes requests first and forwards each path to the server behind it. ${routes.length} route${routes.length > 1 ? "s" : ""}, read from ${b.gateway.server}.`;
      body = `<div class="ab-l"><div class="sys-t" style="font-size:11px">Routes</div><ul>${routes.map((r) => `<li><b>${esc(r.prefix)}</b> → ${r.to ? esc(r.to) : "<i>a server keel could not match</i>"}<span class="sys-s"> ${r.how === "keel.json" ? "set in keel.json" : r.how === "paths" ? "its endpoints sit under this path" : r.how === "port" ? "same port" : r.how === "name" ? "matched by name" : "set gateway.routes in keel.json"}${r.target ? " · " + esc(r.target.slice(0, 60)) : ""}</span></li>`).join("")}</ul></div>`;
    } else if (b.kind === "api") {
      const eps = b.id === "svc" ? sys.eps.filter((e) => sys.groups[0].ids.includes(e.id)) : sys.eps.filter((e) => srvOf(e) === b.process);
      const share = new Map(sys.costs.map((x) => [x.e.id, x.w]));
      const top = [...eps].sort((a, c) => (share.get(c.id) || 0) - (share.get(a.id) || 0)).slice(0, 10);
      const untested = eps.filter((e) => !e.tests).length, open = eps.filter((e) => /No sign-in/.test(e.access || "")).length;
      const p = profileOf(b.process, S.profile), own = window.keel.profileFor?.(b.process);
      const where = own ? `its own size, <b>${esc(sizeLabel(own))}</b>` : window.keel.isExample?.(p.name) ? `the <b>${esc(sizeLabel(p.name))}</b> size: an example, not this server` : `the <b>${esc(sizeLabel(p.name))}</b> size`;
      what = `A server process that answers the API. ${eps.length} endpoints run here, on their own CPU.`;
      body = `<div class="sys-s" style="margin:0 0 8px">Runs at ${where}: ${p.cores} cores, ${p.workers} workers, ${p.dbPool} database connections.${own ? "" : ` Give it its own with <code>"server": "${esc(b.process)}"</code> in a keel.json → capacity profile.`}</div><div class="ab-k"><span><b>${eps.length}</b> endpoints</span><span><b>${untested}</b> with no test</span><span><b>${open}</b> with no sign-in seen</span></div>`
        + list("Busiest endpoints", top.map((e) => item(e, `${Math.round((share.get(e.id) || 0) * 100)}% of traffic${issues.get(e.id) ? " · ⚠ " + issues.get(e.id) : ""}`)), eps.length);
    } else if (b.kind === "db" && b.id !== "cache") {
      const rows = sys.tables.map((t) => { const es = into.get(t.id) || []; return { t, r: es.filter((e) => e.kind === "reads").length, w: es.filter((e) => e.kind === "writes").length }; })
        .sort((a, c) => c.r + c.w - a.r - a.w);
      what = b.id === "replica" ? "Copies of the database that take the reads, so the main one keeps up with writes." : `Where the data is kept: ${sys.tables.length} tables or collections.`;
      body = list("Most used tables", rows.slice(0, 10).map((x) => item(x.t, `${x.r} reads · ${x.w} writes`)), rows.length);
    } else if (b.kind === "cache" && sys.stores.length && !S.added.has("cache")) {
      const uses = sys.stores.flatMap((t) => into.get(t.id) || []);
      what = `${b.title}: an in-memory store the code already uses, ${uses.length} times, for cache, sessions or queues.`;
      body = list("Code that uses it", uses.slice(0, 10).map((e) => by.get(e.source)).filter(Boolean).map((n) => item(n, n.file ? esc(n.file.split("/").pop()) : "")), uses.length);
    } else if (b.kind === "cache") {
      what = "Keeps hot reads in memory so they skip the database.";
      body = list("Reads it would take", sys.hotReads.slice(0, 8).map((name) => { const t = sys.tables.find((x) => x.name === name); return t ? item(t) : `<li>${esc(name)}</li>`; }), sys.hotReads.length);
    } else if (b.kind === "workers") {
      what = "Background jobs that run outside the request, from a queue or a schedule.";
      body = list("Jobs", sys.jobs.slice(0, 10).map((j) => item(j, `${(into.get(j.id) || []).length} places start it`)), sys.jobs.length);
    } else if (b.kind === "int") {
      const n = sys.internals.find((x) => x.id === b.node);
      const callers = (into.get(b.node) || []).map((e) => by.get(e.source)).filter(Boolean);
      what = `One of your own services${n?.configKey ? `, reached through ${n.configKey}` : ""}. ${callers.length} places call it; if it is slow or down, those requests wait or fail.`;
      body = list("Code that calls it", callers.slice(0, 10).map((x) => item(x, x.file ? esc(x.file.split("/").pop()) : "")), callers.length);
    } else if (b.kind === "ext") {
      const exts = b.id === "ext:more" ? sys.externals.slice(6) : sys.externals.filter((x) => x.name === b.title);
      if (b.id === "ext:more") { what = "The other outside services this system calls."; body = list("Services", exts.map((x) => item(x, `${(into.get(x.id) || []).length} callers`)), exts.length); }
      else {
        const callers = exts.flatMap((x) => (into.get(x.id) || []).map((e) => by.get(e.source))).filter(Boolean);
        const ex = exts[0];
        what = ex?.unresolved ? `Outside calls whose address is built at runtime, so keel cannot tell where they go. ${callers.length} places.`
          : `An outside company or service${ex?.configKey ? `, reached through ${ex.configKey}. If it is one of your own services, mark it in keel.json → externals: {"${ex.configKey}": {"name": "…", "internal": true}}.` : "."} ${callers.length} places in the code call it; if it is slow or down, those requests wait or fail.`;
        body = list("Code that calls it", callers.slice(0, 10).map((n) => item(n, n.file ? esc(n.file.split("/").pop()) : "")), callers.length);
      }
    } else if (b.kind === "client") {
      const app = b.id.slice(4);
      const pages = G.nodes.filter((n) => n.kind === "page" && (app === "clients" || app === "more" || (n.app || "app") === app || app === "app"));
      const calls = new Set();
      for (const pg of pages) for (const e of from.get(pg.id) || []) if (e.kind === "http") calls.add(e.target);
      what = b.id === "app:clients" ? "Whatever calls the API: scripts, other services, or apps keel did not read." : `The screens people use. ${pages.length} screens.`;
      body = list("Screens", pages.slice(0, 10).map((n) => item(n, n.path ? esc(n.path) : "")), pages.length);
    } else if (b.id === "proxy") {
      const t = sys.infra.proxy?.timeoutMs;
      what = `A proxy in front of the servers (keel.json → infra.proxy).${t ? ` It gives up on a request after ${fmtMs(t)}.` : ""}`;
    } else if (b.kind === "lb") {
      what = "Spreads requests over the API servers, so one busy or broken server does not take the site down." + (sys.infra.loadBalancer ? ` Already in place, with ${baseCfg().servers} server${baseCfg().servers > 1 ? "s" : ""} behind it.` : "");
    }
    return `<div class="about"><div class="ab-h"><div><div class="sys-t" style="font-size:12px">${esc(b.title)}</div><div class="sys-s">${esc(what)}</div></div><button class="ab-x" data-pick="" title="close">×</button></div>
      ${body}<div class="actions"><button class="btn" data-fault-go="${esc(b.id)}">Simulate an outage here</button><button class="btn" data-open-map="${esc(b.id)}">Open in Map ↗</button></div></div>`;
  }

  // Preserve readable pixels per box even when a tall service list would shrink the SVG.
  function sizeBoard(port, mode, anchor) {
    const svg = port.querySelector("svg");
    const {width, height} = svg.viewBox.baseVal;
    const fit = Math.min(port.clientWidth / width, port.clientHeight / height);
    // readable: show everything when it still reads well at 80% or more, otherwise 100% and scroll
    const scale = mode === "fit" ? fit : mode === "read" ? Math.max(1, Math.min(1.4, fit)) : mode==="auto" ? (fit>=.8?Math.min(fit,1.25):1) : mode;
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

  // what the numbers in keel.json → infra say about each other: a proxy that gives up first, more database
  // connections than the database allows, servers with no size of their own
  function checksHtml(sys, boxes) {
    const infra = sys.infra, out = [];
    const servers = boxes.filter((b) => b.kind === "api" && b.process && !b.gateway).map((b) => b.process);
    const sizes = servers.map((sv) => profileOf(sv, S.profile));
    if (infra.proxy?.timeoutMs && sizes.length) {
      const app = Math.max(...sizes.map((x) => x.timeoutMs || 30000));
      out.push(infra.proxy.timeoutMs < app
        ? ["warn", `The proxy gives up after ${fmtMs(infra.proxy.timeoutMs)}, before the servers' ${fmtMs(app)} timeout. A slow request fails at the proxy first (a 504), while the server keeps working on it.`]
        : ["ok", `The proxy waits ${fmtMs(infra.proxy.timeoutMs)}, longer than the servers' ${fmtMs(app)} timeout.`]);
    }
    const pool = infra.database?.poolPerProcess;
    if (pool && sizes.length) {
      const per = sizes.reduce((a, x) => a + x.workers * pool * (S.servers / (x.replicas ? baseCfg().servers : 1)), 0);
      const max = infra.database.maxConnections;
      out.push(max ? [per > max ? "bad" : per > max * 0.8 ? "warn" : "ok", `At most ${fmt(per)} database connections (${pool} per process × every process of every server)${per > max ? `, more than the database's limit of ${fmt(max)}. New connections are refused once it is reached.` : `, within the database's limit of ${fmt(max)}.`}`]
        : ["info", `At most ${fmt(per)} database connections (${pool} per process × every process). Add infra.database.maxConnections to check it against the database's limit.`]);
    }
    if (S.profile === "@servers") {
      const own = servers.filter((sv) => window.keel.profileFor(sv));
      if (own.length < servers.length) out.push(["info", `${servers.length - own.length} of ${servers.length} servers have no size of their own and use <b>${esc(sizeLabel(window.keel.DEFAULT_PROFILE))}</b>. Add <code>"server": "file.js"</code> to a keel.json → capacity profile, or a keel.server label in the --infra file.`]);
    } else if (window.keel.isExample?.(S.profile)) out.push(["warn", "These are keel's example sizes, not your servers. Add yours in keel.json → capacity.profiles, or pass --infra."]);
    const dead = window.KEEL.nodes.filter((n) => n.kind === "endpoint" && n.mounted === false).length;
    if (dead) out.push(["info", `${dead} endpoint${dead > 1 ? "s" : ""} in route files nothing mounts are left out: they serve no traffic.`]);
    const lost = sys.gateways.flatMap((g) => g.routes.filter((r) => !r.to));
    if (lost.length) out.push(["warn", `The gateway sends ${lost.map((r) => r.prefix).join(", ")} to a server keel could not match. Name it in keel.json → gateway.routes.`]);
    if (!out.length) return "";
    const mark = { ok: "✓", info: "·", warn: "!", bad: "✕" };
    return `<div class="checks"><div class="sys-t" style="font-size:12px">Checks</div>${out.map(([k, t]) => `<div class="chk ${k}"><span>${mark[k]}</span><span>${t}</span></div>`).join("")}</div>`;
  }

  function render() {
    readTokens();
    const h = window.keel;
    if (!h?.costOf) return;
    const whole = (S.sys ??= readSystem(h));
    const sys = focus(whole, featureIds(whole, S.feature));
    const ups = ((S.upsBy ??= {})[S.feature || "all"] ??= upgradesFor(sys));
    const profiles = h.PROFILES, start = baseCfg();
    // open on the sizes the team gave: each server's own when any server has one, else keel.json → capacity.default
    // or the first profile they supplied; keel's built-in examples only when there is nothing else (I31)
    const perServer = Object.values(profiles).some((x) => x.server);
    if (!S.profile || (S.profile !== "@servers" && !profiles[S.profile]) || (S.profile === "@servers" && !perServer)) S.profile = perServer ? "@servers" : h.DEFAULT_PROFILE;
    if (S.servers === null) { S.servers = start.servers; S.replicas = start.replicas; }
    const p = profileOf(null, S.profile);
    const ladder = (S.ladders ??= {})[`${S.profile}|${S.feature || "all"}`] ??= ladderFor(sys, ups, S.profile);
    if (S.auto) { const c = configAt(ladder, S.rps); S.added = new Set(c.added); S.servers = c.servers; S.replicas = c.replicas; }
    const mods = modsFor(ups, S.added, S.servers, S.replicas);
    const prices = window.KEEL.config?.capacity?.monthlyUSD || {};
    const price = u => Number.isFinite(prices[u.id]) && prices[u.id] >= 0 ? prices[u.id] : null;
    const extras = ups.map(u => [u, u.count ? S[u.count] - start[u.count] : Number(S.added.has(u.id))]).filter(([,n]) => n > 0);
    const monthly = extras.reduce((v,[u,n]) => v + (price(u) || 0) * n, 0);
    const base = simulateAll(sys, S.profile, S.rps, modsFor(ups, new Set(), start.servers, start.replicas));
    const r = simulateAll(sys, S.profile, S.rps, mods);
    const { boxes, links, lanes } = (S.layout = layout(sys));
    const stepLabel = (st) => st.id === "scale" ? `Run ${st.n} API servers behind ${window.KEEL.infra?.loadBalancer ? "your" : "a"} load balancer` : st.id === "replica" ? `Add read replica ${st.n}`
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
    if (!keep) S.zoom = "auto";
    S.layoutKey = key;
    resizeBoard.disconnect();
    const at = Object.fromEntries(boxes.map((b) => [b.id, b]));
    const path = ([a, b]) => { const s = at[a], t = at[b]; const x1 = s.x + s.w, y1 = s.y + s.h / 2, x2 = t.x, y2 = t.y + t.h / 2, mx = (x1 + x2) / 2;
      return x2 > x1 ? `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` : `M${s.x + s.w / 2},${s.y + s.h} C${s.x + s.w / 2},${y2} ${t.x + t.w / 2},${y2} ${t.x + t.w / 2},${t.y}`; };
    $("#system").innerHTML = `
      <div class="sys-main">
        <div class="sys-head">
          <div class="sys-intro"><div class="sys-t">System design</div>
            <details><summary>${h.isExample?.(S.profile) ? 'Example sizes' : 'Simulation'} · How it works</summary>
            <div class="sys-s">${S.feature && S.feature !== "all" ? `Only <b>${esc(S.feature.replace(/^(area|ep):/, "").replace("ep:", ""))}</b>: its traffic and the parts of the backend it uses. ` : ""}${S.profile === "@servers" ? "Each server runs at its own size (keel.json → capacity or --infra). " : h.isExample?.(S.profile) ? "<b>Example sizes, not your servers.</b> Add yours in keel.json → capacity.profiles or with --infra. " : `Every server at the <b>${esc(sizeLabel(S.profile))}</b> size${p.replicas ? ` (${esc(p.replicas)} replicas, ${esc(p.cores)} cores in all)` : ""}. `}Each server box has its own CPU and load. Dots are requests: green got an answer, red failed. Add an upgrade on the right to see what it changes.</div></details></div>
          <div class="sys-ctl">
            <div class="feat"><select id="sysfeature" aria-label="Feature to simulate" title="Simulate one feature">${(() => { const o = featureOptions(whole);
              const opt = (v, l) => `<option value="${esc(v)}" ${(S.feature || "all") === v ? "selected" : ""}>${esc(l)}</option>`;
              return opt("all", "Whole system · all traffic")
                + `<optgroup label="Feature areas">${o.areas.map((g) => opt("area:" + g.name, `${g.name} · ${g.eps} endpoints · ${Math.round(g.share * 100)}% of traffic`)).join("")}</optgroup>`
                + (o.watched.length ? `<optgroup label="Watched flows">${o.watched.map((w) => opt("ep:" + w.ep.id, `★ ${w.name}`)).join("")}</optgroup>` : "")
                + `<optgroup label="All endpoints">${o.busiest.map((e) => opt("ep:" + e.id, e.name.replace(" /api/", " /"))).join("")}</optgroup>`; })()}</select>
              <button class="btn" data-trace="1" title="fly through the functions one request runs, in the 3D map">▶ Trace a request</button></div>
            <div class="seg">${(perServer ? ["@servers"] : []).concat(Object.keys(profiles)).map((k) => `<button data-sprof="${esc(k)}" class="${S.profile === k ? "on" : ""}" title="${k === "@servers" ? "each server at the size given for it; the rest at the default size" : profiles[k].server ? "this size for every server (it was given for " + esc(profiles[k].server) + ")" : "this size for every server"}">${k === "@servers" ? "each server's own size" : esc(sizeLabel(k)) + " size"}</button>`).join("")}</div>
            <label>Traffic <input type="range" id="sysrps" min="0" max="6" step="0.01" value="${Math.log10(S.rps)}"><b>${fmt(S.rps)} req/s</b></label>
          </div>
        </div>
        <div class="sys-board">
        <div class="sys-zoom"><span class="sys-hint">Scroll or drag · Click to inspect</span>
          <button data-zoom="out" aria-label="Zoom out">−</button><span class="sys-scale"></span><button data-zoom="in" aria-label="Zoom in">+</button>
          <button data-zoom="read">Readable</button><button data-zoom="fit">Fit all</button></div>
        <div class="sys-legend" aria-label="Legend"><span><i class="ln solid"></i>request or query</span><span><i class="ln dashed"></i>outside call or background job</span>
          <span><i class="dt" style="background:${C.ok}"></i>answered</span><span><i class="dt" style="background:${C.bad}"></i>failed</span><span><i class="bar"></i>load on each box</span></div>
        <div class="loadStatus" aria-live="polite">
          <strong>${active?S.repaired?"Recovery model":"Outage model":r.worst>=1?"Over capacity":r.worst>=.8?"Near capacity":"Within model capacity"}</strong>
          <span>${esc(scenario.target?.name||r.bottleneck)} · ${fmt(S.result.failed??S.rps*S.result.fail)} failed/s · ${fmt(S.result.delayed||0)} delayed/s</span>
          ${scenario.before?`<span>${S.repaired?"Before":"After"} fix · ${fmt((S.repaired?scenario.before:scenario.after).failed)} failed/s</span>`:""}
        </div>
        <div class="sys-port" tabindex="0" aria-label="System diagram">
        <svg class="sys-svg" viewBox="0 0 ${W} ${H}">
          <defs><pattern id="sysgrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="${C.grid}" stroke-opacity=".55"/></pattern></defs>
          <rect width="${W}" height="${H}" fill="url(#sysgrid)"/>
          ${lanes.map((ln) => `<g class="lane-band"><rect x="${ln.x}" y="10" width="${ln.r - ln.x}" height="${H - 20}" rx="14" fill="${C.f[ln.i % C.f.length]}" fill-opacity="${C.light ? 0.06 : 0.045}" stroke="${C.f[ln.i % C.f.length]}" stroke-opacity=".22" stroke-dasharray="3 5"/>
            <text x="${ln.x + 14}" y="34" class="lane-t" fill="${C.f[ln.i % C.f.length]}">${ln.name}</text><text x="${ln.x + 14}" y="50" class="lane-s">${ln.about}</text></g>`).join("")}
          ${links.map((l, i) => `<path id="sl${i}" d="${path(l)}" fill="none" stroke="${C.edge}" opacity="${connected(l) ? (links.length > 30 && !focusBox ? 0.35 : 1) : 0.09}" stroke-width="1.4" ${l[2] === "ext" || l[2] === "job" ? 'stroke-dasharray="4 4"' : ""}/>`).join("")}

          ${boxes.map((b) => { const u = boxLoad(b, r); const col = b.kind === "client" ? C.ok : tone(u);
            return `<g class="sbox ${active===b.id?S.repaired?"recovering":"outage":u>=1?"over":""} ${S.pick === b.id ? "picked" : ""}" role="button" tabindex="0" aria-label="${esc(b.title)}: show what it does" data-box="${esc(b.id)}" transform="translate(${b.x},${b.y})"><rect width="${b.w}" height="${b.h}" rx="11" fill="${C.card}" stroke="${active === b.id ? color : col}" stroke-width="${active === b.id ? 3 : 1}"/>
              <title>${esc(b.title)} · ${esc(b.sub)}</title>${serviceIcon(b)}<text x="38" y="23" class="sb-t">${esc(short(b.title,18))}</text><text x="12" y="39" class="sb-s">${active === b.id ? (S.repaired ? "Fix simulated" : "Simulated outage") : esc(short(b.sub,21))}</text>
              ${b.kind === "client" ? "" : `<rect x="12" y="52" width="${b.w - 64}" height="7" rx="2" fill="${C.track}"/><rect x="12" y="52" width="${Math.min(1, u) * (b.w - 64)}" height="7" rx="2" fill="${col}"/>
              <text x="${b.w - 12}" y="59" text-anchor="end" class="sb-v" fill="${col}">${b.kind === "ext" || b.kind === "int" ? fmt(r.load.ext) + "/s" : u >= 2 ? fmt(u) + "× over" : Math.round(u * 100) + "%"}</text>`}</g>`; }).join("")}
        </svg></div>
        <canvas id="syspk" aria-hidden="true" style="position:absolute;pointer-events:none"></canvas>
        </div>
        <div class="sys-foot">
          <div><span>Load limit</span><b>${fmt(r.cap)} req/s</b>${S.added.size ? `<i style="color:${r.cap > base.cap ? C.ok : C.dim}">was ${fmt(base.cap)}</i>` : ""}</div>
          <div><span>Capacity limit</span><b style="color:${tone(r.worst)}">${r.bottleneck}</b></div>
          <div><span>At ${fmt(S.rps)} req/s</span><b style="color:${S.result.fail ? C.bad : C.ok}">${S.result.fail ? (S.result.fail * 100).toFixed(1) + "% failed" : "all answered"}</b></div>
          <div><span>Base latency</span><b>${r.lat >= 1000 ? (r.lat / 1000).toFixed(1) + " s" : Math.round(r.lat) + " ms"}</b></div>
        </div>
      </div>
      <div class="sys-side">${aboutHtml(S.pick, sys, boxes)}${checksHtml(sys, boxes)}${scenario.html}
        <label class="auto"><input type="checkbox" id="sysauto" ${S.auto ? "checked" : ""}> <b>Auto</b> add each upgrade when traffic needs it</label>
        ${extras.length && Object.keys(prices).length ? `<p>Added cost · $${monthly.toFixed(2)}/month ${extras.some(([u]) => price(u) === null) ? "(partial, missing prices)" : ""}</p>` : ""}
        ${nextHtml}${pathHtml}
        <div class="sys-t" style="font-size:13px">Upgrades</div>
        <div class="sys-s" style="margin-bottom:10px">Suggested from what the map found, cheapest first. Add one to see the effect. <b>code</b> is engineering time only; $ to $$$ is rough running cost.</div>
        ${ups.map((u) => { const alone = simulateAll(sys, S.profile, S.rps, u.count === "servers" ? modsFor(ups, new Set(), start.servers + 1, start.replicas) : u.count === "replicas" ? modsFor(ups, new Set(), start.servers, start.replicas + 1) : modsFor(ups, new Set([u.id]), start.servers, start.replicas));
          const on = u.count ? S[u.count] > start[u.count] : S.added.has(u.id);
          return `<div class="up ${on ? "on" : ""}" data-up="${u.id}"><div class="up-h"><span class="up-i">${u.icon}</span><b>${esc(u.title)}</b><span class="up-c">${price(u) === null ? u.cost : "$"+price(u)+"/mo"}</span></div>
            ${u.inPlace ? `<div class="up-in">✓ ${esc(u.inPlace)}</div>` : ""}<div class="up-w">${esc(u.why)}${S.firstAt?.[u.id] ? `<span class="when">needed from about ${fmt(S.firstAt[u.id])} req/s</span>` : `<span class="when">not on the growth path for this server</span>`}</div><div class="up-f"><span>alone: ${fmt(base.cap)} → <b style="color:${alone.cap > base.cap * 1.2 ? C.ok : C.dim}">${fmt(alone.cap)}</b> req/s</span><button class="btn ${on ? "on" : ""}">${on ? (u.count ? `✓ ${S[u.count]}` : "✓ added") : "+ add"}</button></div></div>`; }).join("")}
        <div class="sys-s" style="margin-top:10px">Estimates from the code's shape and the server sizes in <code>keel.json → capacity</code>, not measurements. Confirm with a load test before you spend money.</div>
      </div>`;
    const port = $(".sys-port");
    sizeBoard(port, S.zoom);
    port.scrollTo(left, top);
    resizeBoard.observe(port);
    S.paths = links.map((_, i) => $(`#sl${i}`));
    S.traffic = $("#syspk").getContext("2d");
    S.port = port;
    // Sample each curve once from the cubic used in the static SVG. Interpolate
    // by cumulative length so a dot crosses a bend at the same speed.
    S.curves = links.map(l=>sampleCurve(path(l)));
    startTraffic();
    S.paths.forEach((path,i)=>{
      const [a,b,kind]=links[i];
      const title=document.createElementNS("http://www.w3.org/2000/svg","title");
      const action={req:"sends requests to",job:"queues work for",query:"queries",read:"reads from",ext:"contacts"}[kind]||kind;
      title.textContent=at[a].title+" "+action+" "+at[b].title;
      path.append(title);
    });
    for(const box of port.querySelectorAll(".sbox")){
      const highlight=on=>{
        const id=box.dataset.box,near=new Set([id]);
        S.paths.forEach((path,i)=>{
          const [a,b]=links[i],match=a===id||b===id;
          if(match){near.add(a);near.add(b)}
          path.classList.toggle("related",on&&match);
          path.classList.toggle("distant",on&&!match);
        });
        for(const node of port.querySelectorAll(".sbox"))node.classList.toggle("distant",on&&!near.has(node.dataset.box));
      };
      box.onmouseenter=box.onfocus=()=>highlight(true);
      box.onmouseleave=box.onblur=()=>highlight(false);
    }
  }

  const SEGMENTS=48;
  function sampleCurve(path){
    const [ax,ay,bx,by,cx,cy,dx,dy]=path.slice(1).split(/[, C]+/).map(Number);
    const points=new Float32Array((SEGMENTS+1)*3);
    let distance=0;
    for(let i=0;i<=SEGMENTS;i++){
      const t=i/SEGMENTS,u=1-t,j=i*3;
      const x=u*u*u*ax+3*u*u*t*bx+3*u*t*t*cx+t*t*t*dx;
      const y=u*u*u*ay+3*u*u*t*by+3*u*t*t*cy+t*t*t*dy;
      if(i)distance+=Math.hypot(x-points[j-3],y-points[j-2]);
      points[j]=x;points[j+1]=y;points[j+2]=distance;
    }
    return points;
  }

  // The overlay is only as large as the visible viewport, even at maximum zoom.
  // No SVG mutations or layout reads per packet.
  function tick(time){
    S.raf=0;
    if(document.body.dataset.view!=="system"||document.hidden||document.body.classList.contains("changeOpen"))return;
    const ctx=S.traffic;
    if(!ctx)return;
    const cv=ctx.canvas,port=S.port;
    ctx.clearRect(0,0,cv.width,cv.height);
    if(document.body.classList.contains("motion")||!S.streams.length)return;
    S.raf=requestAnimationFrame(tick);
    const w=port.clientWidth,h=port.clientHeight;
    if(!w||!h)return;
    const svg=port.querySelector(".sys-svg");
    const rect=svg.getBoundingClientRect(),bounds=port.getBoundingClientRect();
    const scale=rect.width/svg.viewBox.baseVal.width;
    const ratio=Math.min(devicePixelRatio||1,2);
    const left=port.offsetLeft,top=port.offsetTop;
    if(cv.width!==Math.round(w*ratio)||cv.height!==Math.round(h*ratio)){
      cv.width=Math.round(w*ratio);cv.height=Math.round(h*ratio);
    }
    const layout=left+":"+top+":"+w+":"+h;
    if(cv.dataset.layout!==layout){
      cv.dataset.layout=layout;
      Object.assign(cv.style,{left:left+"px",top:top+"px",width:w+"px",height:h+"px"});
    }
    const dt=Math.min(50,Math.max(0,time-(S.lastTick||time-16.67)))/16.67;
    S.lastTick=time;
    const spawn=dt*(.08+Math.log10(1+S.rps)*.12)*Math.min(1,12/S.streams.length);
    for(const stream of S.streams){
      if(S.packets.length>=400)break;
      if(Math.random()<spawn*(stream.l[2]==="req"?1:.5))
        S.packets.push({i:stream.i,t:0,segment:3,bad:Math.random()<S.result.fail,speed:.006+Math.random()*.006});
    }
    const radius=Math.max(1.6,2.8*scale)*ratio;
    let keep=0;
    for(const pk of S.packets){
      pk.t+=pk.speed*dt;
      if(pk.t>=(pk.bad ? .8 : 1))continue;
      S.packets[keep++]=pk;
      const p=S.curves[pk.i],dist=pk.t*p[SEGMENTS*3+2];
      while(pk.segment<SEGMENTS*3&&p[pk.segment+2]<dist)pk.segment+=3;
      const i=pk.segment,frac=(dist-p[i-1])/(p[i+2]-p[i-1]||1);
      const x=(p[i-3]+(p[i]-p[i-3])*frac)*scale+rect.left-bounds.left;
      const y=(p[i-2]+(p[i+1]-p[i-2])*frac)*scale+rect.top-bounds.top;
      if(x<0||y<0||x>w||y>h)continue;
      ctx.beginPath();ctx.arc(x*ratio,y*ratio,radius,0,Math.PI*2);
      ctx.fillStyle=pk.bad?C.bad:C.ok;ctx.fill();
    }
    S.packets.length=keep;
    // The transparent canvas overlays the SVG. Keep traffic behind service cards.
    for(const box of S.boxes){
      const x=box.x*scale+rect.left-bounds.left, y=box.y*scale+rect.top-bounds.top;
      if(x>w||y>h||x+box.w*scale<0||y+box.h*scale<0)continue;
      ctx.clearRect(x*ratio,y*ratio,box.w*scale*ratio,box.h*scale*ratio);
    }
  }

  function startTraffic(){
    if(!S.raf&&S.mounted&&document.body.dataset.view==="system"&&!document.hidden){
      S.lastTick=0;
      S.raf=requestAnimationFrame(tick);
    }
  }
  document.addEventListener("visibilitychange",startTraffic);
  new MutationObserver(startTraffic).observe(document.body,{attributes:true,attributeFilter:["class"]});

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
          const b0 = baseCfg();
          if (id === "scale") S.servers = S.servers > b0.servers ? b0.servers : b0.servers + 1;
          else if (id === "replica") S.replicas = S.replicas > b0.replicas ? b0.replicas : b0.replicas + 1;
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
        if (e.target.id === "sysfeature") { S.repaired = false; S.feature = e.target.value; S.added = new Set(); S.servers = baseCfg().servers; S.replicas = baseCfg().replicas; S.packets = []; render(); return; } if (e.target.id === "sysauto") { S.auto = e.target.checked; if (!S.auto) { S.added = new Set(); S.servers = baseCfg().servers; S.replicas = baseCfg().replicas; } render(); } });
      box.addEventListener("input", (e) => { if (e.target.id === "sysrps") { S.rps = Math.round(10 ** +e.target.value * 10) / 10; e.target.nextElementSibling.textContent = fmt(S.rps) + " req/s";
        clearTimeout(S.t);
        S.t = setTimeout(() => {
          const focused = document.activeElement === e.target;
          render();
          if (focused) $("#sysrps")?.focus({preventScroll:true});
        }, 100); } });
    }
    render();
    startTraffic();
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
