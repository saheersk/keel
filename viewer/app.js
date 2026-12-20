/* keel viewer: the codebase as floors (screens → app logic → API → server logic → data), drawn in Map, 3D or System view.
   Data comes from graph.js (window.KEEL), written by `keel analyze`. */
(() => {
  const { ForceGraph3D, THREE, UnrealBloomPass, SpriteText } = window.HV;
  const G = window.KEEL;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  const mdb = (s) => md(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const MONO = "JetBrains Mono, SF Mono, ui-monospace, Menlo, monospace";

  // ================================================================ vocabulary
  const LAYERS = (G.meta.layers || []).map((l) => (typeof l === "string" ? { name: l, about: "" } : l));
  // Older snapshots identified some Next.js API exports as screens.
  const handled = new Set(G.edges.filter(e=>e.kind==="handles").map(e=>e.target));
  for(const n of G.nodes)if(handled.has(n.id)&&n.lang==="ts"&&/(^|\/)(pages|app)\/api\//.test(n.file||"")){
    n.kind="handler";n.layer=3;
  }
  for(const n of G.nodes)if(n.kind==="page" && /^export const [A-Z_]+:\s*Record<.*ReactNode/.test(n.code||""))n.kind="component";
  const KINDS = {
    page:             { label: "Screen",           size: 5,   shape: "box" },
    component:        { label: "Component",        size: 1.4, shape: "cube" },
    hook:             { label: "Hook",             size: 1.6, shape: "sphere" },
    function_ts:      { label: "App function",     size: 1.3, shape: "sphere" },
    endpoint:         { label: "API endpoint",     size: 3,   shape: "gate" },
    missing_endpoint: { label: "Missing endpoint", size: 4,   shape: "gate" },
    handler:          { label: "Route handler",    size: 2,   shape: "cone" },
    function:         { label: "Server function",  size: 1.3, shape: "gem" },
    service:          { label: "Service",          size: 2.4, shape: "cyl" },
    job:              { label: "Background job",   size: 4,   shape: "ring" },
    table:            { label: "Database table",   size: 5,   shape: "barrel" },
    external:         { label: "Outside service",  size: 5,   shape: "portal" },
    test:             { label: "Test",             size: 1.4, shape: "tetra" },
  };
  const GREENS = ["#83baff","#b09bff","#62e8c5","#f5bb73","#77ceef","#b4de7e"];
  const VIEWS = {
    map: { label: "Map", bg: "#0b0e15", floor: GREENS, dim: "#1b2b26", bloom: 0 },
    "2d": { label: "2D", hidden: true, bg: "#0b0e15", floor: GREENS, dim: "#1b2b26", bloom: 0 },
    "3d": { label: "3D", bg: "#0b0e15", floor: GREENS, dim: "#16241f", bloom: 0.16 },
    system: { label: "System", bg: "#0b0e15", floor: GREENS, dim: "#16241f", bloom: 0 },
  };
  const EDGE = {
    http: "#7dffa8", calls: "#8fb8a8", renders: "#a9ead0", handles: "#7dffa8", depends: "#5c7a6e",
    reads: "#e1e8a8", writes: "#ff8a1f", enqueues: "#ffc23d", runs: "#ffc23d", external: "#e8f0ea", tests: "#c6ff8a",
  };
  const VIA = { http: "calls API", calls: "calls", renders: "shows", handles: "runs", depends: "first checks", reads: "reads", writes: "writes",
    enqueues: "queues", runs: "worker runs", external: "talks to", tests: "tests" };
  const VIA_COLOR = Object.fromEntries(Object.entries(VIA).map(([k, v]) => [v, EDGE[k]]));
  const STATE = { high: "#ff4545", medium: "#ff8a1f", low: "#8fb8a8", added: "#7dffa8", modified: "#ff8a1f", removed: "#ff4545", impacted: "#ffc23d", ok: "#7dffa8" };
  const SEV = { high: STATE.high, medium: STATE.medium, low: STATE.low };
  const CAT = { security: { label: "Security", icon: "⛨" }, performance: { label: "Performance", icon: "⚡" }, readability: { label: "Readability", icon: "✎" } };
  for (const f of G.findings || []) CAT[f.category] ??= { label: f.category.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()), icon: "◆" };
  const UI = G.config?.ui || {};
  const COL = 520, CELL = 46, PER_ROW = 9;
  const kindOf = (n) => (n.kind === "function" && n.lang === "ts" ? "function_ts" : n.kind);
  const layerY = l => (2.5 - l) * 170;
  const colX = (l) => (l - 2) * COL;

  // pixel numerals (3×5 LED cells) for the big numbers
  const GLYPHS = { 0: "111101101101111", 1: "010110010010111", 2: "111001111100111", 3: "111001111001111", 4: "101101111001001", 5: "111100111001111",
    6: "111100111101111", 7: "111001001001001", 8: "111101111101111", 9: "111101111001111", "%": "101001010100101", ".": "000000000000010",
    "+": "000010111010000", x: "000101010101000", "-": "000000111000000", "/": "001001010100100", " ": "000000000000000" };
  function pixels(text, color) {
    const chars = String(text).split("").filter((c) => GLYPHS[c] !== undefined);
    const cell = 8, w = chars.length * 4 * cell - cell;
    let rects = "";
    chars.forEach((c, i) => [...GLYPHS[c]].forEach((b, j) => {
      if (b === "1") rects += `<rect x="${i * 4 * cell + (j % 3) * cell}" y="${Math.floor(j / 3) * cell}" width="${cell - 1.5}" height="${cell - 1.5}" rx="1"/>`;
    }));
    return `<svg class="px" viewBox="0 0 ${Math.max(w, 1)} ${5 * cell}" preserveAspectRatio="xMinYMid meet" style="fill:${color}">${rects}</svg>`;
  }

  // ================================================================ data
  const nodes = G.nodes.map((n) => ({ ...n, k: kindOf(n), layer: n.layer ?? 3 }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = G.edges.filter((e) => byId.has(e.source) && byId.has(e.target)).map((e) => ({ ...e }));
  const out = new Map(), inc = new Map();
  for (const n of nodes) { out.set(n.id, []); inc.set(n.id, []); }
  for (const l of links) { out.get(l.source).push(l); inc.get(l.target).push(l); }
  const idOf = (x) => (typeof x === "object" ? x.id : x);
  const counts = nodes.reduce((m, n) => ((m[n.k] = (m[n.k] || 0) + 1), m), {});
  const LIBRARY = !counts.endpoint && !counts.page;
  // the headline test number: API endpoints for apps, all code for libraries
  const headCov = () => (LIBRARY ? cov?.backend : cov?.endpoints);
  const perFloor = nodes.reduce((m, n) => ((m[n.layer] = (m[n.layer] || 0) + 1), m), {});
  const findings = G.findings || [];
  const findingsOf = new Map();
  for (const f of findings) { if (!findingsOf.has(f.node)) findingsOf.set(f.node, []); findingsOf.get(f.node).push(f); }
  const cov = G.coverage;
  const untestedRisk = new Map((cov?.untestedEndpoints || []).map((r) => [r.id, r]));
  const authors = [...new Set(nodes.flatMap((n) => (n.owners || []).map((o) => o.name)))];
  const AUTHOR_COLORS = ["#7dffa8", "#ff8a1f", "#6ee7ff", "#ffc23d", "#b69cff", "#ff7ac8", "#c6ff8a", "#e8f0ea"];
  const authorColor = (a) => AUTHOR_COLORS[authors.indexOf(a) % AUTHOR_COLORS.length];
  const churns = nodes.map((n) => n.churn || 0).sort((a, b) => a - b);
  const pct = (v) => { let i = 0; while (i < churns.length && churns[i] < v) i++; return i / Math.max(1, churns.length - 1); };
  const heat = (t) => { const s = [[30, 60, 50], [125, 255, 168], [255, 194, 61], [255, 69, 69]]; const x = t * 3, i = Math.min(2, Math.floor(x)), f = x - i;
    return `rgb(${s[i].map((v, j) => Math.round(v + (s[i + 1][j] - v) * f)).join(",")})`; };
  const shortName = (n) => (n.k === "endpoint" ? n.name.replace(" /api/", " /") : n.name);
  const fmtPath = (p) => esc(p.replace(/^\/api(?=\/)/, "")).replace(/\{([a-z_]+?)(_id)?\}/gi, "<i>:$1</i>");

  // 2D board: each floor is a column, units laid out in a tidy grid, grouped by area then name
  const grid2d = new Map();
  function layout2d() {
    grid2d.clear();
    for (let l = 0; l < 6; l++) {
      const shown = nodes.filter((n) => n.layer === l && visible(n));
      const inFloor = [...shown, ...nodes.filter((n) => n.layer === l && !visible(n))].sort((a, b) => visible(b) - visible(a) || (a.group || a.file || "").localeCompare(b.group || b.file || "") || a.name.localeCompare(b.name));
      const rows = Math.ceil(shown.length / PER_ROW);
      inFloor.forEach((n, i) => grid2d.set(n.id, { x: (l - 2) * COL + ((i % PER_ROW) - (PER_ROW - 1) / 2) * CELL, y: ((rows - 1) / 2 - Math.floor(i / PER_ROW)) * CELL }));
    }
    if (state.view === "2d") for (const n of nodes) { const p = grid2d.get(n.id); n.fx = n.x = p.x; n.fy = n.y = p.y; }
  }

  // ================================================================ state
  const savedView = localStorage.getItem("keel.view") || UI.defaultView;
  const state = {
    view: savedView === "game" ? "3d" : ["map","3d","system"].includes(savedView) ? savedView : "map",
    sel: null, flow: null, trail: [], colorMode: G.diff ? "change" : "floor", hiddenFloors: new Set([5]), focusFloor: null,
    labels: "key", detail: nodes.length > 3000 || links.length > 15000 ? "key" : localStorage.getItem("keel.detail") || (LIBRARY ? "all" : "key"), isolate: false, issueGroup: localStorage.getItem("keel.issueGroup") || "rule", tab: G.diff ? "impact" : UI.defaultTab || "brief", explore: "api", dtab: "overview",
    q: "", author: null, catFilter: null, tour: null, focus: null, fitPending: false,
  };
  // Light theme: the same views, with a light grey for units that are not the point (no change, no issue…)
  const LIGHT_VIEWS = Object.fromEntries(Object.entries(VIEWS).map(([k, v]) => [k, { ...v, dim: "#c5cfda" }]));
  const theme = () => (document.body.classList.contains("theme") ? LIGHT_VIEWS : VIEWS)[state.view];

  // ================================================================ graph helpers
  const outOf = (id, kind) => out.get(id).filter((l) => !kind || l.kind === kind).map((l) => byId.get(idOf(l.target))).filter(Boolean);
  const inOf = (id, kind) => inc.get(id).filter((l) => !kind || l.kind === kind).map((l) => byId.get(idOf(l.source))).filter(Boolean);
  const list = (arr, max = 4) => { const names = [...new Set(arr.map((x) => `\`${shortName(x)}\``))]; return names.length <= max ? names.join(", ") : names.slice(0, max).join(", ") + ` and ${names.length - max} more`; };

  function flowOf(id) {
    const up = new Set([id]), down = new Set([id]);
    const walk = (set, dir) => {
      const st = [id];
      while (st.length) {
        const x = st.pop();
        for (const l of (dir === "down" ? out : inc).get(x)) {
          if (l.kind === "tests") continue;
          const y = idOf(dir === "down" ? l.target : l.source);
          if (!set.has(y)) { set.add(y); if (!(dir === "up" && byId.get(y).k === "page")) st.push(y); }
        }
      }
    };
    walk(down, "down"); walk(up, "up");
    const all = new Set([...up, ...down]);
    const fl = new Set(links.filter((l) => { const s = idOf(l.source), t = idOf(l.target); return (up.has(s) && up.has(t)) || (down.has(s) && down.has(t)); }));
    return { all, up, down, links: fl };
  }

  // ================================================================ plain-words explanation, generated from the graph
  function explain(n) {
    const f = flowOf(n.id);
    const inFlow = (k, set = f.all) => [...set].map((x) => byId.get(x)).filter((x) => x && x.k === k && x.id !== n.id);
    const writes = [...new Set([...f.links].filter((l) => l.kind === "writes" && f.down.has(idOf(l.source))).map((l) => byId.get(idOf(l.target))))].filter(Boolean);
    const reads = inFlow("table", f.down).filter((t) => !writes.includes(t));
    const ext = [...inFlow("external", f.down), ...inFlow("job", f.down)];
    const screens = inFlow("page", f.up);
    const tail = () => [
      writes.length ? `Along the way it changes ${list(writes)}` + (reads.length ? ` and looks up ${list(reads, 3)}.` : ".") : reads.length ? `It only looks things up (${list(reads, 4)}); it does not change saved data.` : "",
      ext.length ? `It also hands work to ${list(ext)}.` : "",
    ].filter(Boolean).join(" ");
    switch (n.k) {
      case "endpoint": {
        const h = outOf(n.id, "handles")[0];
        const callers = inOf(n.id, "http");
        return [`This is a door into the server: when an app sends a **${n.method}** request to \`${n.path}\`, the server runs \`${h?.name ?? "its handler"}\`` + (h?.file ? ` in \`${h.file.split("/").pop()}\`.` : "."),
          callers.length ? `It is used by ${list(callers)}` + (screens.length ? `, so people reach it from the ${list(screens)} screen${screens.length > 1 ? "s" : ""}.` : ".") : "No screen in the apps calls it, so it is used by something else (a webhook, a link in an email, another service) or it is no longer used.",
          tail()].join(" ");
      }
      case "missing_endpoint":
        return `The app tries to call \`${n.method} ${n.path}\`, but the server has no such entry point. When someone triggers it they get an error. It was probably renamed or removed on the server without updating the app.`;
      case "page":
        return [`\`${n.name}\` is a screen in the ${n.app || ""} app.`, outOf(n.id, "renders").length ? `It is built from ${list(outOf(n.id, "renders"))}.` : "",
          inFlow("endpoint", f.down).length ? `To show and save its information it talks to ${plural(inFlow("endpoint", f.down).length, "API endpoint")}: ${list(inFlow("endpoint", f.down), 3)}.` : "It does not talk to the server directly.", tail()].join(" ");
      case "component": case "hook": case "function_ts": {
        const users = inOf(n.id);
        return [`\`${n.name}\` is a ${KINDS[n.k].label.toLowerCase()} in the ${n.app || ""} app` + (users.length ? `, used by ${list(users)}.` : ", and nothing else in the app uses it."),
          inFlow("endpoint", f.down).length ? `It reaches the server through ${list(inFlow("endpoint", f.down), 3)}.` : "", screens.length ? `People see it on ${list(screens)}.` : ""].join(" ");
      }
      case "handler": case "function": case "service": {
        const eps = inFlow("endpoint", f.up);
        const callers = inOf(n.id).filter((x) => x.k !== "test" && x.k !== "endpoint");
        return [`\`${n.name}\` is server code in \`${n.file}\`.`,
          eps.length ? `It runs when someone uses ${plural(eps.length, "API endpoint")}` + (eps.length <= 3 ? ` (${list(eps)})` : "") + "." : callers.length ? "" : "No API endpoint leads here, so it runs from somewhere else (a worker, a command, startup).",
          callers.length ? `Called by ${list(callers)}.` : "", tail()].join(" ");
      }
      case "table": {
        const w = inOf(n.id, "writes"), r = inOf(n.id, "reads");
        const eps = inFlow("endpoint", f.up);
        return `\`${n.name}\` is a database table` + (n.model ? ` (the \`${n.model}\` model)` : "") + `: one of the filing cabinets where the product keeps information. ${plural(w.length, "piece")} of code change it and ${plural(r.length, "piece")} read it, reachable from ${plural(eps.length, "API endpoint")}.`;
      }
      case "job":
        return `\`${n.name.replace("job: ", "")}\` is background work: instead of making the person wait, the server writes a to-do note and a separate worker picks it up. Queued by ${list(inOf(n.id, "enqueues"))}; done by ${list(outOf(n.id, "runs"))}. ` + tail();
      case "external":
        return `${n.name} is an outside company's service the product depends on. If it is slow or down, these parts are affected: ${list(inOf(n.id), 5)}.`;
      case "test":
        return `\`${n.name}\` is an automated test. It uses ${plural(outOf(n.id, "tests").filter((x) => x.k === "endpoint").length, "API endpoint")} and runs through ${plural(n.reach || 0, "unit")} of code; if any of them breaks, this test fails.`;
    }
    return "";
  }

  // walkthrough: who calls it (one path upward), then what it runs, in the order the code runs it
  const inFlowUp = (n) => [...flowOf(n.id).up].map((x) => byId.get(x)).filter((x) => x && x.id !== n.id);
  function walkthrough(id) {
    const steps = [], up = [];
    let cur = byId.get(id);
    for (let i = 0; i < 4 && cur.k !== "page"; i++) {
      const p = inc.get(cur.id).map((l) => ({ l, x: byId.get(idOf(l.source)) })).filter((o) => o.x && o.x.k !== "test")
        .sort((a, b) => a.x.layer - b.x.layer)[0];
      if (!p || up.some((u) => u.x.id === p.x.id) || p.x.id === id) break;
      up.unshift(p); cur = p.x;
      if (cur.k === "page") break;
    }
    up.forEach((p, i) => steps.push({ id: p.x.id, from:up[i-1]?.x.id, edge:up[i-1]?.l.kind, line:up[i-1]?.l.line, depth: 0, via: i === 0 ? "starts at" : VIA[up[i - 1].l.kind] ?? up[i - 1].l.kind }));
    steps.push({ id, from:up.at(-1)?.x.id, edge:up.at(-1)?.l.kind, line:up.at(-1)?.l.line, depth: 0, via: up.length ? VIA[up[up.length - 1].l.kind] ?? "reaches" : "starts at", self: true });
    const seen = new Set(steps.map(s => s.id));
    const order = (l) => (l.kind === "depends" ? -1 : l.kind === "handles" ? 0 : l.line ?? 1e9);
    (function down(x, depth) {
      if (depth > 6 || steps.length > 80) return;
      for (const l of [...out.get(x)].filter((l) => l.kind !== "tests" || byId.get(x).k === "test").sort((a, b) => order(a) - order(b))) {
        const y = idOf(l.target);
        if (steps.length >= 80) break;
        const again = seen.has(y);
        steps.push({ id: y, from:x, edge:l.kind, depth, via: VIA[l.kind] ?? l.kind, line: l.line, again });
        if (!again) { seen.add(y); down(y, depth + 1); }
      }
    })(id, 1);
    return steps.filter(s => !s.again);
  }
  function stepWhy(s) {
    const n = byId.get(s.id);
    if (s.again) return "already shown above";
    const first = (n.doc || "").split(/(?<=\.)\s/)[0];
    if (first && first.length < 160) return first;
    switch (n.k) {
      case "table": return s.via === "writes" ? "saves or changes rows here" : "looks rows up here";
      case "endpoint": return `${n.method} request to the server`;
      case "external": return "calls an outside service";
      case "job": return "puts work on the background queue";
      case "page": return "the screen a person is using";
      default: {
        const words = n.name.split(".").pop().replace(/^_/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
        return words + (n.file ? ` · ${n.file.split("/").pop()}` : "");
      }
    }
  }

  // ================================================================ colour: by floor by default, by a signal otherwise
  const floorColor = (l) => theme().floor[l] ?? "#8fb8a8";
  function baseColor(n) {
    switch (state.colorMode) {
      case "change": return n.change ? STATE[n.change] : n.impacted ? STATE.impacted : theme().dim;
      case "owner": { const a = n.owners?.[0]?.name; if (!a || (state.author && a !== state.author)) return theme().dim; return authorColor(a); }
      case "churn": return n.churn ? heat(pct(n.churn)) : theme().dim;
      case "coverage":
        if (n.k === "test") return floorColor(5);
        if (n.tests === undefined || n.k === "external") return theme().dim;
        if (n.lineCoverage !== undefined) return heat(1 - n.lineCoverage);
        return n.tests ? STATE.ok : n.k === "endpoint" || n.k === "handler" ? STATE.high : "#7a3a30";
      case "issues": return n.worst ? SEV[n.worst] : theme().dim;
      default: return n.k === "missing_endpoint" ? STATE.high : floorColor(n.layer);
    }
  }
  const inScope = (n) => (!state.flow || state.flow.all.has(n.id)) && (state.focusFloor === null || n.layer === state.focusFloor);
  // "key" detail shows the units that explain the system; small helpers appear when they matter (in a flow, changed, with an issue)
  const KEY_KINDS = new Set(["page", "endpoint", "missing_endpoint", "handler", "service", "job", "table", "external", "test"]);
  const important = (n) => KEY_KINDS.has(n.k) || n.change || n.worst === "high" || n.worst === "medium" || (n.degree || 0) >= 8
    || (state.flow && state.flow.all.has(n.id)) || n.id === state.sel;
  const visible = (n) => state.tour ? state.tour.points.has(n?.id) : !!n && !state.hiddenFloors.has(n.layer) && (state.listFocus ? state.listFocus.has(n.id) || (!state.prOnly && n.k === "test" && state.listFocusTests) : state.detail === "all" || important(n) || (LIBRARY && nodes.length > 3000)) && (!state.isolate || !state.flow || state.flow.all.has(n.id));
  const nodeColor = (n) => state.tour ? (n.id===state.focus ? "#93ffbf" : n.id===state.tour.cur?.from ? "#e3f1ff" : "#48756a") : (n.id === state.focus ? "#88ffc2" : inScope(n) ? baseColor(n) : theme().dim);
  const nodeScale = (n) => (n.id === state.focus ? 1.35 : inScope(n) ? 1 : 0.45) * (KINDS[n.k]?.size ?? 1.5) * (1 + Math.sqrt(n.degree || 0) * 0.15);
  const linkShown = (l) => visible(byId.get(idOf(l.source))) && visible(byId.get(idOf(l.target)));
  const activeLink = l => state.tour ? idOf(l.target) === state.focus : state.flow?.links.has(l);
  const linkColor = (l) => {
    if(state.tour) return activeLink(l)?"#93ffbf":"#264d40";
    if(!state.flow && state.colorMode==="change" && l.change)return l.change==="removed"?STATE.removed:STATE.added;
    if(document.body.classList.contains("theme"))return state.flow ? (state.flow.links.has(l)?"#076484":"rgba(63,88,111,.05)") : "rgba(30,81,125,.19)";
    if (state.flow) return state.flow.links.has(l) ? EDGE[l.kind] ?? "#8fb8a8" : "rgba(60,90,80,0.04)";
    if (state.colorMode === "change") return l.change === "removed" ? STATE.removed : l.change === "added" ? STATE.added : "rgba(80,120,100,0.06)";
    return "rgba(117,211,199,0.13)";
  };

  // ================================================================ problem chips: colour only where something matters
  const ruleLabel = (f) => f.rule.split(".").pop().replace(/-/g, " ");
  function chipFor(n) {
    if (state.simChip?.id === n.id) return { text: state.simChip.text, color: STATE.high };
    if (state.flow && !state.flow.all.has(n.id)) return null;
    if (n.k === "missing_endpoint") return { text: "missing endpoint", color: STATE.high };
    const sn = shortName(n).split(".").pop();
    const nm = sn.length > 22 ? sn.slice(0, 21) + "…" : sn;
    if (state.colorMode === "change" && n.change) return { text: `${n.change} · ${nm}`, color: STATE[n.change] };
    if (state.colorMode === "coverage" && untestedRisk.has(n.id)) return { text: `untested · ${nm}`, color: STATE.high };
    const fs = findingsOf.get(n.id);
    const showMedium = state.colorMode === "issues" || (state.flow && state.flow.all.has(n.id));
    if (fs && (n.worst === "high" || (n.worst === "medium" && showMedium))) {
      const f = fs.find((x) => x.severity === n.worst) || fs[0];
      return { text: `${ruleLabel(f)} · ${nm}`, color: SEV[f.severity] };
    }
    return null;
  }

  // ================================================================ 3D scene
  const geo = {
    box: new THREE.BoxGeometry(1.6, 1.1, 1.6), cube: new THREE.BoxGeometry(1, 1, 1), sphere: new THREE.SphereGeometry(0.62, 12, 10),
    gate: new THREE.OctahedronGeometry(0.75), cone: new THREE.ConeGeometry(0.6, 1.3, 6), gem: new THREE.DodecahedronGeometry(0.6),
    cyl: new THREE.CylinderGeometry(0.6, 0.6, 1, 10), ring: new THREE.TorusGeometry(0.6, 0.22, 8, 18), barrel: new THREE.CylinderGeometry(0.7, 0.7, 1.1, 14),
    portal: new THREE.TorusKnotGeometry(0.45, 0.14, 48, 8), tetra: new THREE.TetrahedronGeometry(0.7), flat: new THREE.PlaneGeometry(1.15, 1.15),
  };
  for (const g of Object.values(geo)) g.computeBoundingSphere();

  // How one unit looks: its shape, colour, size and whether it is dimmed (out of the current flow or floor).
  function nodeLook(n) {
    const dim = !state.tour && !inScope(n);
    let s = state.tour ? (n.id===state.focus || n.id===state.tour.cur?.from ? 17 : 9)
      : Math.cbrt(nodeScale(n)) * (dim ? 3 : n.id===state.sel || n.id===state.focus ? 9 : important(n) ? 6.6 : 4.8);
    const shape = state.view === "2d" ? "flat" : state.view === "3d" ? (["page", "table", "external"].includes(n.k) ? "box" : "cube") : KINDS[n.k]?.shape ?? "cube";
    let color = nodeColor(n);
    // Status text lives in a screen-space review list, independent of zoom.
    const chip = chipFor(n);
    if (chip && !state.tour && !dim) {
      color = chip.color;
      if (!state.sel) s *= 1.28;
    }
    return { shape, dim, color, s };
  }

  // Units are drawn in batches (one instanced mesh per shape and opacity, one line set for the quiet links), so a
  // 16,000-unit map costs a handful of draw calls instead of one per unit and link. The force graph still keeps one
  // empty placeholder per unit for layout, hover, click and drag; the placeholder hit-tests the shape drawn for it.
  const looks = new Map();  // node object -> nodeLook, for the units drawn now
  const probe = new THREE.Mesh(geo.cube, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const hitAt = new THREE.Vector3(), hitSize = new THREE.Vector3(), hitTurn = new THREE.Quaternion(), hits = [];
  class UnitHit extends THREE.Object3D {
    raycast(raycaster, out) {
      const n = this.__data, k = looks.get(n);
      if (!k || !this.visible) return;
      const g = geo[k.shape], r = g.boundingSphere.radius * k.s;
      hitAt.set(n.x || 0, n.y || 0, n.z || 0);
      hitSize.copy(g.boundingSphere.center).multiplyScalar(k.s).add(hitAt);
      if (raycaster.ray.distanceSqToPoint(hitSize) > r * r) return;  // cheap miss for nearly every unit
      probe.geometry = g;
      probe.matrixWorld.compose(hitAt, hitTurn, hitSize.setScalar(k.s));
      hits.length = 0;
      probe.raycast(raycaster, hits);
      for (const h of hits) { h.object = this; out.push(h); }
    }
  }
  const unitHit = () => new UnitHit();

  // Limit GPU objects and force calculations for the overview. Search still uses the full index.
  const large = nodes.length > 3000 || links.length > 15000;
  const ranked = large ? [...nodes].sort((a,b) => (b.degree || 0) - (a.degree || 0)) : [];
  function sceneData() {
    if (state.scope) {  // set by the Map view: 3D shows only the level you were inside
      const inScope = ranked.length ? ranked : [...nodes].sort((a, b) => (b.degree || 0) - (a.degree || 0));
      const shown = inScope.filter((n) => state.scope.has(n.id) && !state.hiddenFloors.has(n.layer)).slice(0, 900);
      const keep = new Set(shown.map((n) => n.id));
      return { nodes: shown, links: links.filter((l) => keep.has(idOf(l.source)) && keep.has(idOf(l.target))).slice(0, 5000) };
    }
    if (!large || state.detail === "all") return {nodes,links};
    const priority = n => n.id === state.sel || n.id === state.focus || state.flow?.all.has(n.id) || state.listFocus?.has(n.id);
    const shown = ranked.filter(n => visible(n) && priority(n)).slice(0,700);
    const keep = new Set(shown.map(n => n.id));
    for (const n of ranked) {
      if (keep.size >= 800) break;
      if (visible(n) && !keep.has(n.id)) { shown.push(n); keep.add(n.id); }
    }
    for (const id of [state.sel,state.focus]) if (id && !keep.has(id) && byId.has(id)) { shown.push(byId.get(id)); keep.add(id); }
    // Keep stable ordering when an existing unit is selected. Reordering starts a new force simulation.
    shown.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    return {nodes:shown,links:links.filter(l => keep.has(idOf(l.source)) && keep.has(idOf(l.target))).slice(0,4000)};
  }
  function problemTab(n) {
    if (n.k === "missing_endpoint") return "overview";
    if (state.colorMode === "coverage" && (n.tests === 0 || n.lineCoverage < 1)) return "tests";
    if (findingsOf.get(n.id)?.length) return "issues";
    return "overview";
  }
  function inspect(n) {
    select(n.id, {fly:true, dtab:problemTab(n)});
  }

  // A fixed-size target is usable even when several markers project onto the same pixel.
  const review = document.createElement("details");
  review.id = "map-review";
  document.body.append(review);
  const styles = document.createElement("style");
  styles.textContent = `
    #map-review {position:fixed;top:calc(var(--top) + var(--gut) + 8px);left:calc(var(--left-w) + 2 * var(--gut));z-index:6;
      width:min(360px,calc(100vw - var(--left-w) - 4 * var(--gut)));background:#0d1918;color:#ecfff8;border:1px solid #475953;
      border-radius:10px;font:500 14px/1.45 system-ui;box-shadow:0 6px 22px #0004}
    #map-review summary {cursor:pointer;padding:10px 14px}
    #map-review section {max-height:48vh;overflow:auto}
    #map-review button {text-align:left;border:0;border-top:1px solid #344440;background:none;color:inherit;display:block;width:100%;font:inherit;padding:10px 14px;cursor:pointer;overflow-wrap:anywhere}
    #map-review button:hover,#map-review button:focus-visible {background:#213b34}
    #map-review small {display:block;font:13px/1.5 system-ui;margin-top:3px}
    body[data-view="system"] #map-review {display:none}
    #right .step .t {font-size:13px}
    #right .step .why {font-size:13px;color:#bbd1c9}
    #right .step.cur {background:#193931;border-left-color:var(--cyan)}
    #tour .ctl {display:flex;gap:5px;flex-shrink:0}
    #tour .btn {font-size:13px;padding:7px 10px}
    #tour .hd {flex-wrap:wrap}
    #tour .ttl {font-size:16px}
    #tour .why {overflow:auto;max-height:12vh}
    @media(max-width:1190px) {
      body.touring #left,body.touring #floors {display:none}
      body.touring #tour {left:var(--gut)}
    }
    @media(max-width:820px) {
      body.touring #right {display:none}
      body.touring #tour {right:var(--gut)}
      #map-review {left:var(--gut);width:calc(100vw - 2 * var(--gut));top:auto;bottom:calc(var(--bottom) + var(--gut))}
    }
  `;
  document.head.append(styles);
  function renderReview() {
    review.open = false;
    review.hidden = true;
    if (state.tour || state.sel || state.view === "system") return;
    const items = nodes.filter(n => visible(n) && chipFor(n));
    if (!items.length) return;
    review.hidden = false;
    const title = state.colorMode === "coverage" ? "Review test gaps and issues" : "Review map markers";
    review.innerHTML = `<summary>${title} · ${items.length}</summary><section></section>`;
    review.ontoggle = () => {
      if (!review.open) return;
      review.querySelector("section").innerHTML = items.map(n => {
        const chip = chipFor(n);
        const why = n.k === "missing_endpoint" ? "No matching server route" : problemTab(n) === "tests" ? "No linked test · See test ideas" : findingsOf.get(n.id)?.[0]?.title || chip.text;
        return `<button data-id="${esc(n.id)}">${esc(n.name)}<small style="color:${chip.color}">${md(why)} →</small></button>`;
      }).join("");
    };
  }
  review.onclick = e => {
    const button = e.target.closest("[data-id]");
    if (button) inspect(byId.get(button.dataset.id));
  };
  const graph = ForceGraph3D({ controlType: "orbit" })($("#graph"))
    .graphData(sceneData())
    .nodeId("id")
    .nodeThreeObject(unitHit).nodeThreeObjectExtend(false)
    .nodeLabel((n) => `<div class="nodeTip">
        <span class="nt-k" style="color:${floorColor(n.layer)}">${n.layer + 1} ${esc(LAYERS[n.layer]?.name ?? "")} · ${esc(KINDS[n.k]?.label)}</span>
        ${n.worst ? `<span style="color:${SEV[n.worst]}"> · ${findingsOf.get(n.id)?.length} issue(s)</span>` : ""}<br><b>${esc(shortName(n))}</b><br>
        <span class="nt-f">${esc(n.file ?? "")}${n.line ? ":" + n.line : ""}</span></div>`)
    .nodeVisibility(visible)
    .linkVisibility((l) => linkShown(l) && activeLink(l))  // the quiet links are drawn in one batch, below
    .linkColor(linkColor).linkOpacity(0.7)
    .linkWidth((l) => (activeLink(l) ? state.tour ? 3 : 1.45 : 0))
    .linkDirectionalParticles((l) => (activeLink(l) && !document.body.classList.contains("motion") ? 2 : 0))
    .linkDirectionalParticleWidth(2.2).linkDirectionalParticleSpeed(0.006)
    .linkDirectionalParticleColor((l) => EDGE[l.kind] ?? "#fff")
    .linkDirectionalArrowLength((l) => (activeLink(l) ? 4 : 0)).linkDirectionalArrowRelPos(1)
    .linkDirectionalArrowColor((l) => EDGE[l.kind] ?? "#fff")
    .onNodeRightClick((n,event)=>{event.preventDefault();window.keelMenu?.(n.id,event)})
    .onNodeClick(n => state.tour ? tourMove(state.tour.steps.findIndex(s=>s.id===n.id)-state.tour.i) : inspect(n))
    .onBackgroundClick(() => { if (!state.tour) select(null); })
    .onEngineTick(() => { batch.move = true; batch.project = true; })
    .onEngineStop(() => { if (state.fitPending) { state.fitPending = false; fit(); } })
    .cooldownTicks(large?65:110).warmupTicks(1);
  graph.d3Force("charge").strength(-60).distanceMax(520);
  const RADIUS = 620;  // keep every floor inside its disc, so loose units do not drift off and shrink the view
  graph.d3Force("contain", () => {
    if (state.view === "2d") return;
    for (const n of graph.graphData().nodes) {
      const r = Math.hypot(n.x || 0, n.z || 0);
      if (r > RADIUS) { n.x *= RADIUS / r; n.z *= RADIUS / r; n.vx *= 0.5; n.vz *= 0.5; }
    }
  });
  graph.d3Force("link").distance((l) => (l.kind === "http" || l.kind === "handles" || l.kind === "tests" ? 60 : 24)).strength(0.25);

  const scene = graph.scene();
  // ---- the batches. Drawing happens just before each frame, so many state changes in a row cost one repaint.
  const batch = { paint: true, move: true, meshes: new Map(), group: new THREE.Group() };
  scene.add(batch.group);
  const unitMats = [false, true].map((dim) => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: dim ? 0.28 : 0.95, side: THREE.DoubleSide, depthWrite: !dim }));
  const wireGeo = new THREE.BufferGeometry();
  const wires = new THREE.LineSegments(wireGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
  wires.frustumCulled = false; wires.renderOrder = 10; wires.raycast = () => {};  // as the force graph's own lines: drawn after the units
  batch.group.add(wires);
  const colors = new Map();
  function rgbaOf(str) {  // linear RGB plus alpha, as three's colour parsing does for a material colour
    let v = colors.get(str);
    if (v) return v;
    const c = new THREE.Color(), m = /^rgba?\(([^)]+)\)/.exec(str);
    let a = 1;
    if (m) { const p = m[1].split(",").map(parseFloat); c.setRGB(p[0] / 255, p[1] / 255, p[2] / 255, THREE.SRGBColorSpace); if (p.length > 3) a = p[3]; }
    else c.set(str);
    colors.set(str, v = [c.r, c.g, c.b, a]);
    return v;
  }
  function repaint() { batch.paint = true; batch.labels = null; }
  function paintUnits() {
    looks.clear();
    const groups = new Map();
    for (const n of graph.graphData().nodes) {
      if (!visible(n)) continue;
      const k = nodeLook(n);
      looks.set(n, k);
      const key = k.shape + (k.dim ? "|dim" : "");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(n);
    }
    for (const [key, m] of batch.meshes) if (!groups.has(key)) { m.count = 0; m.visible = false; }
    for (const [key, ns] of groups) {
      let m = batch.meshes.get(key);
      if (!m || m.instanceMatrix.count < ns.length) {
        if (m) { batch.group.remove(m); m.dispose(); }
        const [shape, dim] = key.split("|");
        m = new THREE.InstancedMesh(geo[shape], unitMats[dim ? 1 : 0], 2 ** Math.ceil(Math.log2(Math.max(16, ns.length))));
        m.setColorAt(0, new THREE.Color());
        m.frustumCulled = false; m.raycast = () => {};  // the placeholders do the hit-testing
        m.renderOrder = dim ? 1 : 0;  // faint units blend over the solid ones
        batch.group.add(m); batch.meshes.set(key, m);
      }
      m.count = ns.length; m.visible = true; m.userData.nodes = ns;
      const col = m.instanceColor.array;
      ns.forEach((n, i) => { const c = rgbaOf(looks.get(n).color); col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2]; });
      m.instanceColor.needsUpdate = true;
    }
  }
  function placeUnits() {
    for (const m of batch.meshes.values()) {
      if (!m.count) continue;
      const a = m.instanceMatrix.array, ns = m.userData.nodes;
      for (let i = 0; i < ns.length; i++) {  // uniform scale, no rotation: only the diagonal and the position change
        const n = ns[i], s = looks.get(n).s, o = i * 16;
        a[o] = a[o + 5] = a[o + 10] = s;
        a[o + 12] = n.x || 0; a[o + 13] = n.y || 0; a[o + 14] = n.z || 0;
      }
      m.instanceMatrix.needsUpdate = true;
    }
  }
  function paintWires() {
    const ls = graph.graphData().links.filter((l) => linkShown(l) && !activeLink(l));
    batch.wired = ls;
    if (!wireGeo.attributes.position || wireGeo.attributes.position.count < ls.length * 2) {
      const cap = 2 ** Math.ceil(Math.log2(Math.max(64, ls.length)));
      wireGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cap * 6), 3));
      wireGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(cap * 8), 4));
    }
    const col = wireGeo.attributes.color.array, opacity = graph.linkOpacity();
    ls.forEach((l, i) => {
      const c = rgbaOf(linkColor(l)), o = i * 8;
      col[o] = col[o + 4] = c[0]; col[o + 1] = col[o + 5] = c[1]; col[o + 2] = col[o + 6] = c[2]; col[o + 3] = col[o + 7] = opacity * c[3];
    });
    wireGeo.attributes.color.needsUpdate = true;
    wireGeo.setDrawRange(0, ls.length * 2);
  }
  function placeWires() {
    const p = wireGeo.attributes.position?.array;
    if (!p) return;
    batch.wired.forEach((l, i) => {
      const a = l.source, b = l.target, o = i * 6;
      if (typeof a !== "object" || typeof b !== "object") { batch.move = true; return; }  // the layout has not linked it up yet
      p[o] = a.x || 0; p[o + 1] = a.y || 0; p[o + 2] = a.z || 0; p[o + 3] = b.x || 0; p[o + 4] = b.y || 0; p[o + 5] = b.z || 0;
    });
    wireGeo.attributes.position.needsUpdate = true;
  }
  scene.onBeforeRender = () => {
    if (batch.paint) { batch.paint = false; paintUnits(); paintWires(); batch.move = true; }
    if (batch.move) { batch.move = false; placeUnits(); placeWires(); }
  };
  const controls = graph.controls();
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.5, 0.5, 0.2);
  bloom.enabled = localStorage.getItem("keel.glow") === "1";  // glow is off unless you turned it on
  graph.postProcessingComposer().addPass(bloom);

  // per-view scenery, built once and shown only in its view
  const scenery = { "3d": new THREE.Group(), "2d": new THREE.Group() };
  Object.values(scenery).forEach((g) => scene.add(g));
  LAYERS.forEach((_, i) => {
    const y = layerY(i, "3d") - 8;
    // 3D: square pixel-grid floors with a thin outline in the floor's colour
    const grid = new THREE.GridHelper(1400, 36, 0x7dffa8, 0x1f3a30);
    grid.position.y = y;
    for (const m of [].concat(grid.material)) { m.transparent = true; m.opacity = 0.055; m.depthWrite = false; }
    scenery["3d"].add(grid);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1400, 1400)), new THREE.LineBasicMaterial({ color: VIEWS["3d"].floor[i], transparent: true, opacity: 0.24 }));
    edge.rotation.x = -Math.PI / 2; edge.position.y = y; scenery["3d"].add(edge);
    // 2D: one column per floor, read left to right
    const colm = new THREE.Mesh(new THREE.PlaneGeometry(PER_ROW * CELL + 30, 2400), new THREE.MeshBasicMaterial({ color: VIEWS["2d"].floor[i], transparent: true, opacity: 0.025, depthWrite: false }));
    colm.position.set(colX(i), 0, -30); scenery["2d"].add(colm);
    const colEdge = new THREE.LineSegments(new THREE.EdgesGeometry(colm.geometry), new THREE.LineBasicMaterial({ color: VIEWS["2d"].floor[i], transparent: true, opacity: 0.18 }));
    colEdge.position.copy(colm.position); scenery["2d"].add(colEdge);
  });

  function applyView(view) {
    if(view==="city") return window.keelCity?.open();
    window.keelChange?.close();
    if (state.view !== view && !document.body.classList.contains("motion")) {
      const panel = $(view === "map" ? "#atlas" : view === "system" ? "#system" : "#graph");
      panel?.animate([{opacity:.5},{opacity:1}], {duration:165, easing:"ease-out"});
    }
    if (state.tour) { stopTour(); renderDetail(); }
    if (state.fly && view !== "3d") stopFly();
    clearTimeout(state.fitTimer);state.fitPending=false;
    localStorage.setItem("keel.view", view);
    const back=$("#list [data-review-back]");
    if(back)back.href=reviewUrl();
    document.body.dataset.view = view;
    if (view === "system") {  // the system-design board lives in system.js; the 3D scene pauses behind it
      state.view = view; graph.pauseAnimation(); renderViews(); window.keelSystem?.mount(); return;
    }
    if (view === "map") {  // the zoomable canvas map lives in atlas.js; the 3D scene pauses behind it
      state.view = view; graph.pauseAnimation(); renderViews(); window.keelAtlas?.mount(); return;
    }
    graph.resumeAnimation();
    state.view = view;
    scheduleLabels();
    // a chosen unit shows its whole request path, not just the Map folder it was picked in
    if(state.tab==="routes"||state.sel)state.scope=null;
    for (const [k, g] of Object.entries(scenery)) g.visible = k === view;
    graph.backgroundColor(theme().bg);
    bloom.enabled = theme().bloom > 0 && $("#glow").checked;
    bloom.strength = theme().bloom;
    for (const n of nodes) {
      if (view === "2d") { if (!grid2d.size) layout2d(); const p = grid2d.get(n.id); n.fx = n.x = p.x; n.fy = n.y = p.y; n.z = 0; n.fz = 0; }
      else { n.fx = undefined; n.fz = undefined; n.fy = layerY(n.layer, view); }
    }
    if (view === "2d") layout2d();
    graph.numDimensions(view === "2d" ? 2 : 3);
    controls.enableRotate = view !== "2d";
    controls.mouseButtons.LEFT = view === "2d" ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.autoRotate = view !== "2d" && $("#spin").checked;
    if (view === "2d") graph.cameraPosition({ x: 0, y: 0, z: 2600 }, { x: 0, y: 0, z: 0 }, 0);
    else graph.cameraPosition({ x: 0, y: 900, z: 2400 }, { x: 0, y: -60, z: 0 }, 0);
    state.fitPending = true;
    graph.d3ReheatSimulation();
    clearTimeout(state.fitTimer);
    state.fitTimer = setTimeout(() => { state.fitPending = false; fit(); }, view === "2d" ? 220 : 450);
    renderViews(); refresh();
  }

  // fit the visible units into the space between the side panels
  // Hidden panels have a zero rect, not a usable canvas boundary.
  function sceneBounds() {
    const left = Math.max(...["#tabs","#left"].map(id => $(id).getBoundingClientRect().right)) + 16;
    const right = innerWidth - $("#right").offsetWidth - 16;
    const top = $("#top").offsetHeight + 12;
    const bottom = innerHeight - $("#bar").offsetHeight - 18;
    return {left, right, top, bottom};
  }
  function fit() {
    if(state.tour || state.view!=="3d")return;
    const side = $("#left").getBoundingClientRect().right;
    if(state.view==="3d"){
      const shown=graph.graphData().nodes.filter(n=>visible(n)&&inScope(n));
      if(shown.length)return frameIds(new Set(shown.map(n=>n.id)),650);
    }
    graph.zoomToFit(650,Math.min(innerHeight*.21,60+side/3),visible);
  }
  function refresh() {
    if(!state.tour && (state.view==="map"||state.view==="system"))return;
    if (!state.tour && (large || state.scope || state.scoped)) {
      const data = sceneData();
      const prior=graph.graphData();
      if(prior.nodes.length!==data.nodes.length || prior.links.length!==data.links.length ||
          prior.nodes.some((n,i)=>n!==data.nodes[i]) || prior.links.some((l,i)=>l!==data.links[i])) graph.graphData(data);
      state.scoped = !!state.scope;
      $("#meta").innerHTML = esc(G.meta.name + " · " + data.nodes.length + " of " + nodes.length + " units") + (state.scope ? ` · inside one part <button class="scope-x" data-unscope title="show the whole map again">× show all</button>` : " · search all");
    }
    repaint();
    graph.linkColor(linkColor).linkWidth(graph.linkWidth()).linkDirectionalParticles(graph.linkDirectionalParticles())
      .linkDirectionalArrowLength(graph.linkDirectionalArrowLength()).nodeVisibility(visible).linkVisibility(graph.linkVisibility());
    bloom.strength = ["coverage","issues"].includes(state.colorMode) ? 0 : theme().bloom;
    renderFloors(); renderKey(); renderReview();
  }
  function flyTo(n, dist = 110) {
    clearTimeout(state.fitTimer);
    state.fitPending = false;
    if (n?.x === undefined) {
      requestAnimationFrame(()=>{if(state.sel===n?.id)fit()});
      return;
    }
    controls.autoRotate = false;
    if (state.view === "2d") return graph.cameraPosition({ x: n.x, y: n.y, z: dist * 3.2 }, { x: n.x, y: n.y, z: 0 }, 900);
    if(state.flow?.all.size>1)return frameIds(state.flow.all,550);
    const target = {x:n.x, y:n.y, z:n.z || 0};
    graph.cameraPosition({ x: target.x, y: target.y + dist * 0.32, z: target.z + dist }, target, document.body.classList.contains("motion")?0:540);
  }

  // frame a set of units: centred on them, never closer than a few units' width. zoomToFit cannot do this for a path of
  // one or two units (an empty box puts the camera inside the scene), which is what many issue paths are.
  function frameIds(ids, ms = 800) {
    clearTimeout(state.fitTimer);
    state.fitPending = false;
    const ns = graph.graphData().nodes.filter((n) => ids.has(n.id) && Number.isFinite(n.x) && Number.isFinite(n.y));
    if (!ns.length) return;
    if(state.sel || state.flow)controls.autoRotate = false;
    const lo = { x: Infinity, y: Infinity, z: Infinity }, hi = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const n of ns) for (const a of ["x", "y", "z"]) { const v = n[a] || 0; lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v); }
    const c = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2, z: (lo.z + hi.z) / 2 };
    const half = Math.tan(((graph.camera().fov || 40) * Math.PI) / 360);  // visible half-height per unit of distance
    const {left,right,top,bottom}=sceneBounds();
    const available=Math.max(240,right-left);
    const horizontal=(hi.x-lo.x)/2;
    const vertical=(hi.y-lo.y)/2+(hi.z-lo.z)*.13;
    const dist=Math.max(320,(Math.max(vertical*1.16*innerHeight/Math.max(180,bottom-top),horizontal*innerHeight/available*1.14)/half)+(hi.z-lo.z)*.35);
    if(document.body.classList.contains("motion"))ms=0;  // room for the top bar and the bottom bar
    if (state.view === "2d") return graph.cameraPosition({ x: c.x, y: c.y, z: dist * 1.5 }, c, ms);
    graph.cameraPosition({ x: c.x, y: c.y + dist * 0.3, z: c.z + dist }, c, ms);
  }

  // ================================================================ floor labels, pinned to the floors on screen
  function renderFloors() {
    const counts = Array(LAYERS.length).fill(0);
    for(const n of graph.graphData().nodes)if(visible(n))counts[n.layer]++;
    scenery["3d"].children.forEach((mesh,i)=>mesh.visible=!!counts[Math.floor(i/2)]);
    $("#floors").innerHTML = LAYERS.map((l, i) => perFloor[i] && (counts[i] || state.hiddenFloors.has(i)) ? `<div class="fl ${!counts[i]?"empty":""} ${state.hiddenFloors.has(i) ? "off" : ""} ${state.focusFloor === i ? "focus" : ""}" data-floor="${i}" style="--c:${floorColor(i)}" title="click: highlight this floor">
        <span class="no">${i + 1}</span><div><span class="nm">${esc(l.name)}</span><span class="ct" title="Visible / total · ${counts[i]} / ${perFloor[i]}">${counts[i]}</span><span class="ab">${esc(l.about)}</span></div>
        <span class="eye" data-eye="${i}" title="${state.hiddenFloors.has(i) ? "show" : "hide"} this floor">${state.hiddenFloors.has(i) ? "◌" : "◉"}</span></div>` : "").join("");
    batch.panels=Array.from($("#floors").children);
  }
  const tmp = new THREE.Vector3();
  // Project labels in CSS pixels so zoom never makes the text unreadable.
  const names=document.createElement("div");
  names.id="nodeNames";document.body.append(names);
  // Cache the ranking until visibility, focus or the graph changes. During
  // motion update only transforms, keeping each button tied to its own node.
  const labelPool=new Map();
  const labelKinds=new Set(["endpoint","page","table","external","job","missing_endpoint","handler","service","queue"]);
  let labelFrame=0;
  function labelNodes(cam,left,right,top,bottom){
    if(state.labels==="none"){
      if(labelPool.size){names.replaceChildren();labelPool.clear()}
      return;
    }
    const used=[],onFloor=[];
    const showChange=G.diff&&state.colorMode==="change";
    const overview=!state.sel&&!state.flow&&!state.focus&&state.labels!=="all"&&!showChange;
    const cap=state.labels==="all"?60:overview?14:28, perFloorCap=overview?3:99, gap=overview?44:33;
    const data=graph.graphData().nodes;
    if(!batch.labels||batch.labels.source!==data){
      const priority=n=>n.id===state.focus?1e9:n.id===state.sel?1e8:((showChange&&n.change?1e6:0)+(n.degree||0)+(n.k==="endpoint"?50:0));
      const ranked=data.filter(n=>visible(n)&&inScope(n)&&
        (state.labels==="all"||state.flow||n.id===state.sel||(showChange&&n.change)||labelKinds.has(n.k)));
      ranked.sort((a,b)=>priority(b)-priority(a));
      batch.labels={source:data,ranked};
    }
    labelFrame++;
    for(const n of batch.labels.ranked){
      if((onFloor[n.layer]||0)>=perFloorCap||!Number.isFinite(n.x))continue;
      tmp.set(n.x,n.y,n.z||0).project(cam);
      const x=Math.round((1+tmp.x)*innerWidth/2), y=Math.round((1-tmp.y)*innerHeight/2)-35;
      if(tmp.z>1||tmp.z< -1||x<left||x>right||y<top||y>bottom)continue;
      const text=shortName(n),width=Math.min(195,text.length*8+24);
      const l=Math.round(Math.max(left,Math.min(x-width/2,right-width)));
      if(right-left<width||used.some(b=>l<b.r+8&&l+width>b.l-8&&Math.abs(y-b.y)<gap))continue;
      used.push({l,r:l+width,y});onFloor[n.layer]=(onFloor[n.layer]||0)+1;
      let el=labelPool.get(n.id);
      if(!el){
        el=document.createElement("button");
        el.style.cssText='left:0;top:0;width:'+width+'px;--t:'+floorColor(n.layer);
        el.textContent=text;el.title=n.name;el.dataset.unit=n.id;
        el.onclick=()=>select(n.id,{fly:true});
        names.append(el);labelPool.set(n.id,el);
      }
      el.lastFrame=labelFrame;
      if(el.px!==l||el.py!==y){
        el.px=l;el.py=y;
        el.style.transform='translate3d('+l+'px,'+y+'px,0)';
      }
      el.classList.toggle('now',n.id===state.focus);
      if(used.length>=cap)break;
    }
    for(const [id,el] of labelPool)if(el.lastFrame!==labelFrame){el.remove();labelPool.delete(id)}
  }
  let labelRequest=0;
  const projectedCamera=new THREE.Matrix4();
  let lastBounds=null;

  document.addEventListener("keel:uncover", () => {
    if (state.view === "3d") {
      graph.resumeAnimation();
      scheduleLabels();
    }
  });
  function scheduleLabels(){
    if(!labelRequest&&(state.view==="3d"||state.tour))labelRequest=requestAnimationFrame(placeFloorLabels);
  }
  function placeFloorLabels() {
    labelRequest=0;
    if(document.body.classList.contains("changeOpen"))return;
    if(state.tour){if(graph.camera().view?.enabled)graph.camera().clearViewOffset();pinTourLabels();scheduleLabels();return;}
    if(state.view!=="3d"){if(graph.camera().view?.enabled)graph.camera().clearViewOffset();return}
    const cam = graph.camera();
    const {left,right,top,bottom}=sceneBounds();
    const xOffset=Math.round((innerWidth-left-right)/2);
    const yOffset=Math.round((innerHeight-top-bottom)/2);
    const view=cam.view;
    if(!view?.enabled || view.offsetX!==xOffset || view.offsetY!==yOffset ||
       view.fullWidth!==innerWidth || view.fullHeight!==innerHeight)
      cam.setViewOffset(innerWidth,innerHeight,xOffset,yOffset,innerWidth,innerHeight);
    // Project the floor centres, then pack labels into the visible height.
    // Even when a plane is outside the camera, its label remains reachable.
    if(batch.labels&&!batch.project&&lastBounds&&lastBounds.left===left&&lastBounds.right===right&&
       lastBounds.top===top&&lastBounds.bottom===bottom&&projectedCamera.equals(cam.matrixWorld)&&view?.enabled&&
       batch.zoom===cam.zoom&&batch.fov===cam.fov){
      scheduleLabels();return;
    }
    batch.project=false;batch.zoom=cam.zoom;batch.fov=cam.fov;
    lastBounds={left,right,top,bottom};projectedCamera.copy(cam.matrixWorld);
    const panels=batch.panels||[];
    const space=right-left;
    const mobile=space<450;
    const gap=Math.min(40,(bottom-top-8)/Math.max(1,panels.length));
    const rail=$("#floors");
    rail.classList.toggle("compact",space<700);
    rail.classList.toggle("narrow",mobile);
    rail.style.visibility=space<135?"hidden":"visible";
    labelNodes(cam,left+(mobile?0:space<700?130:196),right,top+(mobile?88:38),bottom);
    const positions=panels.map(el=>{
      const i=Number(el.dataset.floor);
      tmp.set(0,layerY(i)-8,0).project(cam);
      return {el,y:(1-tmp.y)*innerHeight/2-16};
    }).sort((a,b)=>a.y-b.y);
    let prior=top-gap;
    positions.forEach(({el,y},index)=>{
      const maxY=bottom-gap*(panels.length-index);
      const py=mobile?top+Math.floor(index/2)*28:Math.min(maxY,Math.max(prior+gap,y));
      prior=py;
      const px=left+(mobile?(index%2)*space/2:0);
      el.style.transform='translate('+Math.round(px)+'px,'+Math.round(py)+'px)';
    });
    scheduleLabels();
  }
  $("#floors").onclick = (e) => {
    const eye = e.target.closest("[data-eye]");
    const fl = e.target.closest("[data-floor]");
    if (eye) { const i = +eye.dataset.eye; state.hiddenFloors.has(i) ? state.hiddenFloors.delete(i) : state.hiddenFloors.add(i); refresh(); return; }
    if (fl) { const i = +fl.dataset.floor; state.focusFloor = state.focusFloor === i ? null : i; state.hiddenFloors.delete(i); refresh(); fit(); }
  };

  // ================================================================ selection
  function select(id, { fly = false, keepTrail = false, dtab, reveal = true } = {}) {
    clearTimeout(state.deepLinkTimer);
    if (state.tour) stopTour();
    if (state.fly && id !== state.fly.root) stopFly();
    if (id && !keepTrail && state.sel && state.sel !== id) state.trail = [...state.trail.filter((x) => x !== state.sel), state.sel].slice(-8);
    if (!id) { state.trail = []; state.isolate = false; stopTour(); }
    if (id !== state.sel) { clearInterval(sim.run?.timer); sim.run = null; state.simChip = null; }
    state.sel = id;
    state.fid = null;
    state.flow = id ? flowOf(id) : null;
    if (id) state.focusFloor = null;
    state.dtab = dtab || "overview";
    refresh(); renderDetail(); renderList();
    history.replaceState(history.state, "", id ? "#" + encodeURIComponent(id) : location.pathname);
    if (id && state.view === "map") { if (reveal) window.keelAtlas?.reveal(id); }
    else if (id && fly) flyTo(byId.get(id));
    if (!id && state.view === "3d") fit();
  }

  // ================================================================ top bar
  const fmtPct = (a) => (a && a.total ? Math.round((100 * a.covered) / a.total) : 0);
  $("#meta").textContent = [G.meta.name, G.meta.branch, nodes.length.toLocaleString()+" units"].filter(Boolean).join("  /  ");
  function renderViews() {
    $("#views").innerHTML = Object.entries(VIEWS).filter(([, v]) => !v.hidden).map(([k, v], i) => `<button data-view="${k}" class="${state.view === k ? "on" : ""}" title="${v.label} view (key ${i + 1})">${v.label}</button>`).join("") +
      '<button data-view="city" title="Open Keel Skyline full screen (key 4)" aria-haspopup="dialog">Skyline ↗</button>';
  }
  $("#meta").onclick = (e) => { if (e.target.closest("[data-unscope]")) { state.scope = null; refresh(); fit(); } };
  $("#views").onclick = (e) => { const b = e.target.closest("[data-view]"); if (b) window.keelChange?.close(); if (b && b.dataset.view !== state.view) applyView(b.dataset.view); };
  const liveFindings = findings.filter((f) => f.scope !== "dev");
  const issueCount = (c, sev) => liveFindings.filter((f) => f.category === c && (!sev || f.severity === sev)).length;
  const sevColor = (c) => (issueCount(c, "high") ? SEV.high : issueCount(c, "medium") ? SEV.medium : STATE.ok);
  const gaugeRing = (label, v, color, tab, title) => {
    const C = 2 * Math.PI * 15;
    return `<div class="gauge" data-goto="${tab}" title="${esc(title)} · click to open"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="none" stroke="rgba(125,255,168,.12)" stroke-width="3"/>
      <circle cx="18" cy="18" r="15" fill="none" stroke="${color}" stroke-width="3" stroke-dasharray="${(C * v) / 100} ${C}"/></svg>
      <div class="t">${label}<b>${v}%</b></div></div>`;
  };
  $("#gauges").innerHTML = (cov ? gaugeRing(LIBRARY ? "Code tested" : "API tested", fmtPct(headCov()), fmtPct(headCov()) >= 80 ? STATE.ok : STATE.medium, "tests", "API endpoints reached by at least one test") : "")
    + Object.entries(CAT).slice(0, 4).map(([c, v]) => `<div class="gauge" data-goto="issues" data-cat="${c}" title="${v.label} issues in the live product · click to open">
        <div class="t">${v.icon} ${v.label}<b style="color:${sevColor(c)}">${issueCount(c)}</b></div></div>`).join("");
  $("#gauges").onclick = (e) => { const g = e.target.closest("[data-goto]"); if (g) goTab(g.dataset.goto, g.dataset.cat || null); };

  // ================================================================ left panel: one tab per question
  const work = actionBoard(G, liveFindings, esc, renderList);
  const TABS = [
    ...(counts.endpoint ? [["routes","Flows",counts.endpoint]] : []),
    ["brief", "Brief", (G.brief || []).length],
    ...(G.actions ? [["work","Health",liveFindings.length]] : []),

    ["impact", "PR map", G.diff?.changed.length ?? ""],
    ["explore", "Units", nodes.length],
    ["tests", "Tests", cov ? `${fmtPct(headCov())}%` : "–", cov && fmtPct(headCov()) < 60],
    ["issues", "Issues", liveFindings.length, liveFindings.some((f) => f.severity === "high")],
    ["people", "People", authors.length],
    ["evidence", "Monitor", G.runtime?.routes.length ?? G.history?.length ?? ""],
    ...(G.compare ? [["compare", "Compare", G.compare.envs.reduce((a, e) => a + e.new.length, 0) ? "new" : "", G.compare.envs.some((e) => e.new.some((f) => f.severity === "high"))]] : []),
  ].filter(([k]) => !(UI.hideTabs || []).includes(k))
   .sort((a, b) => (UI.tabOrder ? (UI.tabOrder.indexOf(a[0]) + 1 || 99) - (UI.tabOrder.indexOf(b[0]) + 1 || 99) : 0));
  // a list filter also filters the map, so the 3D view shows just those units and what they call
  function setListFocus(list, tests = false) {
    const key = list ? list.map((n) => n.id).join("|") : "";
    if (key === (state.listFocusKey || "")) return;
    state.listFocusKey = key;
    if (!list) { state.listFocus = null; state.listFocusTests = false; }
    else {
      const ids = new Set(list.map((n) => n.id));
      if(!state.prOnly)for (const n of list) for (const l of out.get(n.id) || []) ids.add(idOf(l.target));
      state.listFocus = ids; state.listFocusTests = tests;
    }
    if (state.view === "2d") layout2d();
    refresh(); fit();
  }
  function goTab(tab, cat = null) {
    if (state.sel && state.tab !== tab) select(null);
    if (tab!==state.tab) {state.q=""; $("#q").value=""; $("#list").scrollTop=0;}
    state.tab = tab; state.catFilter = cat;
    if (state.listFocus && tab !== (state.prOnly ? "impact" : "tests")) {
      setListFocus(null);
      if(state.prOnly){state.prOnly=false;window.keelAtlas?.syncPR()}
    }
    if (tab === "tests") { state.colorMode = "coverage"; state.hiddenFloors.delete(5); }
    else if (tab === "issues" || tab === "compare") state.colorMode = "issues";
    else if (tab === "impact" && G.diff) state.colorMode = "change";
    else if (["coverage", "issues", "change"].includes(state.colorMode)) { state.colorMode = "floor"; state.hiddenFloors.add(5); }
    syncControls(); renderTabs(); renderList(); refresh();
  }
  function renderTabs() {
    $("#tabs").innerHTML = TABS.map(([k, l, n, alert]) => `<button data-tab="${k}" class="${state.tab === k ? "on" : ""} ${alert ? "alert" : ""}"><span class="l">${l}</span><span class="n">${n}</span></button>`).join("");
  }
  $("#tabs").onclick = (e) => { const b = e.target.closest("button"); if (b) goTab(b.dataset.tab); };

  const mainIds = (() => {
    const calls = (id) => inc.get(id).filter((l) => l.kind === "http").length;
    const eps = nodes.filter((n) => n.k === "endpoint" && calls(n.id) > 0).sort((a, b) => calls(b.id) - calls(a.id)).slice(0, 8);
    const watched = (G.config?.watch || []).map((w) => nodes.find((e) => e.k === "endpoint" && (e.name === w.endpoint || e.path === w.endpoint || e.id === w.endpoint))).filter(Boolean);
    return new Set([...eps, ...watched].map((n) => n.id));
  })();
  const issueDot = (n) => (n.worst && n.worst !== "low" ? `<span class="dot" style="color:${SEV[n.worst]};width:6px;height:6px;margin:0" title="has a ${n.worst} issue"></span>` : "");
  const changeTag = (n) => (n.change ? `<span class="tag ${n.change}">${n.change}</span>` : n.impacted ? `<span class="tag impacted">impact</span>` : "");
  const row = (n, aside = "", extra = "", sub = "") => {
    const ep = n.k === "endpoint" || n.k === "missing_endpoint";
    const lead = ep ? `<span class="m ${n.method}">${n.method}</span>` : `<span class="dot" style="color:${floorColor(n.layer)}"></span>`;
    const name = ep ? fmtPath(n.path) : esc(n.name);
    return `<div class="row ${ep ? "" : "k"} ${state.sel === n.id ? "sel" : ""}" data-id="${esc(n.id)}" ${extra} title="${esc(n.name)}${n.file ? " · " + esc(n.file) : ""}">${lead}
      <span class="nm">${sub ? `${esc(sub)}<span class="sub">${name}</span>` : name}</span><span class="aside">${mainIds.has(n.id) ? '<span class="tag main" title="one of the most-used flows">main</span>' : ""}${issueDot(n)}${changeTag(n)}${aside}</span></div>`;
  };
  const group = (title, arr, fn = (n) => row(n)) => (arr.length ? `<div class="grp">${esc(title)}</div>` + arr.map(fn).join("") : "");
  const matches = (n) => !state.q || (n.name + " " + (n.file || "") + " " + (n.path || "")).toLowerCase().includes(state.q);
  const meter = (label, a) => `<div class="meter"><span>${label}</span><div class="bar"><i style="width:${fmtPct(a)}%"></i></div><span class="v">${a.covered}/${a.total}</span></div>`;
  const TONE = { good: "green", warn: "", bad: "red", info: "" };
  const BRIEF_GOTO = { overview: "explore", flows: "explore", tests: "tests", people: "people", change: "impact" };
  const card = (label, value, sub, goto, { mint = false, cat = "", color } = {}) =>
    `<div class="card ${mint ? "mint" : ""}" data-goto="${goto}" data-cat="${cat}"><div class="cl">${label}</div><div><strong class="metric">${esc(value)}</strong><div class="cs">${sub}</div></div></div>`;

  function libraryCards() {
    const fns = nodes.filter((n) => n.layer === 3 || n.layer === 1);
    const reached = fns.filter((n) => (n.tests || 0) > 0).length;
    const pct = cov ? fmtPct(cov.backend) : 0;
    const high = liveFindings.filter((f) => f.severity !== "low").length;
    const files = new Set(fns.map((n) => n.file)).size;
    return `<div class="bento">
          ${card("Functions and classes", fns.length, `across ${files} files`, "explore", { mint: true })}
          ${cov ? card("Code a test reaches", `${pct}%`, `${cov.tests} tests · ${fns.length - reached} untested`, "tests", { color: pct >= 80 ? STATE.ok : STATE.medium }) : ""}
          ${card("Priority issues", high, `${liveFindings.length} found in total`, "issues", { color: high ? STATE.medium : STATE.ok })}
          ${(() => { const top = [...fns].sort((a, b) => b.degree - a.degree)[0]; return card("Most connected unit", top?.degree || 0, `links · ${esc(top?.name || "-")}`, "explore"); })()}
        </div>`;
  }
  // A map served by `keel analyze --serve`, `keel branches --serve` or `keel watch` can compare any two branches itself.
  const ROOT=G.diff?.key?"../../":"";
  if(G.diff?.key)state.mergesRef=new URLSearchParams(location.search).get("into")||"";
  // Comparisons are separate HTML pages. Carry the active workspace through every entry point.
  function reviewUrl(key,city=false){
    const view=state.view==="3d"?"3d":"map";
    const query=new URLSearchParams({view:city?"city":view,tab:"impact"});
    if(city)query.set("from",view);
    if(state.mergesRef)query.set("into",state.mergesRef);
    return ROOT+(key?"reviews/"+key+"/":"")+"index.html?"+query;
  }
  function openPair(key,city){
    if(/^[a-f0-9]{16}$/.test(key))location.href=reviewUrl(key,city);
  }
  function refreshReviews(){
    if(state.tab==="impact")renderList();
    document.querySelector("#city")?.dispatchEvent(new Event("keel:reviews"));
  }
  // again=true: the branches moved while the page was open, so read them, the saved comparisons and the merges again.
  function loadRefs(again=false){
    if(state.refs!==undefined&&!again)return;
    if(!again)state.refs=false;
    const saved=fetch(ROOT+"reviews.json",{cache:"no-store"}).then(r=>r.ok?r.json():[]).catch(()=>[]);
    const live=location.protocol.startsWith("http")?fetch("/__keel/refs",{cache:"no-store"}).then(r=>r.ok?r.json():null).catch(()=>null):Promise.resolve(null);
    Promise.all([saved,live]).then(([pairs,refs])=>{
      if(Array.isArray(pairs))for(const p of pairs)if(!(G.reviews||=[]).some(x=>x.key===p.key))G.reviews.push(p);
      state.refs=refs;
      // A served map reads the merges from git now, not from when it was mapped: new pull requests show up.
      const into=new URLSearchParams(location.search).get("into");
      const mapped=G.meta.branch&&G.meta.branch!=="HEAD"?G.meta.branch:"";
      if(!G.diff&&refs)return loadMerges(refs.branches.includes(into)?into:state.mergesRef||mapped||refs.current||"HEAD",again);
      refreshReviews();
    });
  }
  function livePicker(){
    const r=state.refs;
    if(!r)return "";
    const all=[...r.branches,...r.tags];
    const d=G.diff, has=v=>v&&all.includes(v)?v:"";
    const base=state.liveBase||has(d?.base)||(all.find(b=>/^(origin\/)?(main|master|dev|develop)$/.test(b))||all[0]||"");
    const head=state.liveHead||has(d?.head)||(r.current&&r.current!==base?r.current:all.find(b=>b!==base)||"");
    const opts=v=>`<optgroup label="Branches">${r.branches.map(b=>`<option ${b===v?"selected":""}>${esc(b)}</option>`).join("")}</optgroup>`
      +(r.tags.length?`<optgroup label="Tags">${r.tags.map(b=>`<option ${b===v?"selected":""}>${esc(b)}</option>`).join("")}</optgroup>`:"");
    return `<section class="reviewPicker live"><small>Compare two branches</small>
      <label>Before<select data-live-base>${opts(base)}</select></label>
      <button class="swap" data-swap title="swap before and after" aria-label="Swap before and after">⇅</button>
      <label>After<select data-live-head>${opts(head)}</select></label>
      <button class="btn" data-build ${state.building?"disabled":""}>${state.building?"Mapping both sides…":"Compare"}</button>
      ${state.building?`<div class="buildBar"><i></i></div><div class="note" data-build-stage>Keel maps the code at both points. Large repositories take a minute.</div>`:""}
      ${state.buildError?`<div class="callout red">${esc(state.buildError)}</div>`:""}</section>`;
  }
  async function buildComparison(root,city){
    const base=root.querySelector("[data-live-base]").value, head=root.querySelector("[data-live-head]").value;
    state.liveBase=base;state.liveHead=head;state.buildError="";
    if(base===head){state.buildError="Pick two different branches.";return refreshReviews()}
    state.building=true;refreshReviews();
    // Show what the server is doing: which side it is mapping and how far it got.
    const poll=setInterval(async()=>{
      try{const s=await (await fetch("/__keel/compare/status")).json();
        if(s.busy)for(const el of document.querySelectorAll("[data-build-stage]"))el.textContent=`${s.text[0].toUpperCase()+s.text.slice(1)}${s.done!=null&&s.total?` · ${s.done} of ${s.total}`:""} · ${Math.round(Date.now()/1000-s.started)}s`;}catch{}
    },700);
    try{
      const res=await fetch("/__keel/compare",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({base,head})});
      const pair=await res.json();
      if(!res.ok)throw new Error(pair.error||"The comparison failed.");
      openPair(pair.key,city);
    }catch(e){state.buildError=e.message;state.building=false;refreshReviews()}
    finally{clearInterval(poll)}
  }
  // Before and after, side by side: what each side holds, then what moved.
  function beforeAfter(d){
    const t=d.totals;
    if(!t)return "";
    const rows=[["units","Units"],["endpoints","Endpoints"],["screens","Screens"],["tables","Tables"],["tests","Tests"],["issues","Issues"],["high","High-risk issues"]];
    const delta=(a,b,worse)=>{const x=b-a;if(!x)return '<em class="same">same</em>';const bad=worse?x>0:x<0;return `<em class="${bad?"worse":"better"}">${x>0?"+":""}${x}</em>`};
    const gone=d.changed.map(id=>byId.get(id)).filter(n=>n?.change==="removed");
    const added=d.changed.map(id=>byId.get(id)).filter(n=>n?.change==="added");
    const edited=d.changed.map(id=>byId.get(id)).filter(n=>n?.change==="modified");
    const list=(arr,cls)=>arr.slice(0,6).map(n=>`<button class="ba-unit ${cls}" data-id="${esc(n.id)}">${esc(shortName(n))}</button>`).join("")+(arr.length>6?`<span class="tag">+${arr.length-6}</span>`:"");
    const fixed=d.fixedFindings||[], fresh=(d.newFindings||[]).map(id=>findings.find(f=>f.id===id)).filter(Boolean);
    return `<section class="beforeAfter"><div class="ba-head"><span>Before<b>${esc(d.base)}</b></span><span>After<b>${esc(d.head||"working tree")}</b></span></div>
      <table>${rows.map(([k,l])=>`<tr><th>${l}</th><td>${t.before[k]}</td><td>${t.after[k]} ${delta(t.before[k],t.after[k],k==="issues"||k==="high")}</td></tr>`).join("")}</table>
      <div class="ba-cols"><div><small>Only before · ${gone.length}</small>${list(gone,"gone")||'<span class="dim">nothing removed</span>'}
          ${fixed.length?`<small>Issues fixed · ${fixed.length}</small>${fixed.slice(0,4).map(f=>`<div class="ba-issue fixed">${esc(f.title)}</div>`).join("")}`:""}</div>
        <div><small>Only after · ${added.length}</small>${list(added,"new")||'<span class="dim">nothing added</span>'}
          ${fresh.length?`<small>Issues introduced · ${fresh.length}</small>${fresh.slice(0,4).map(f=>`<button class="ba-issue new" data-fid="${esc(f.id)}">${esc(f.title)}</button>`).join("")}`:""}</div></div>
      ${edited.length?`<small>Changed on both sides · ${edited.length}</small><div class="ba-edited">${list(edited,"edit")}</div>`:""}</section>`;
  }
  // ---- Recent merges: which branch came in, and what it changed ----
  const ago=(iso)=>{const s=(Date.now()-Date.parse(iso))/1000;if(!(s>=0))return "";
    for(const [n,w] of [[31536e3,"year"],[2592e3,"month"],[604800,"week"],[86400,"day"],[3600,"hour"],[60,"minute"]])if(s>=n)return plural(Math.floor(s/n),w)+" ago";return "just now"};
  const mergeName=(m)=>m.branch||m.title||m.subject||m.sha.slice(0,10);
  function loadMerges(ref,quiet=false){
    state.mergesRef=ref;
    if(!quiet){state.liveMerges=null;refreshReviews()}
    fetch("/__keel/merges?ref="+encodeURIComponent(ref),{cache:"no-store"}).then(r=>r.ok?r.json():[]).catch(()=>[])
      .then(list=>{if(state.mergesRef===ref){state.liveMerges=list;refreshReviews()}});
  }
  function mergeList(){
    const live=!!state.refs, list=state.liveMerges??G.merges??[];
    const into=state.mergesRef||list[0]?.into||(G.meta.branch!=="HEAD"?G.meta.branch:"")||"this branch";
    const built=new Set((G.reviews||[]).map(p=>p.key)), pairOf=new Map((G.reviews||[]).map(p=>[p.key,p]));
    const pick=live?`<label class="mergeRef">Merges into<select data-merge-ref>${[...new Set([into,...state.refs.branches])].map(b=>`<option ${b===into?"selected":""}>${esc(b)}</option>`).join("")}</select></label>`:"";
    if(!list.length)return `<section class="merges">${pick||`<small>Recent merges</small>`}<div class="note">${state.liveMerges===null&&live?"Reading the history…":`No merges found on <b>${esc(into)}</b>. Merges show here once branches are merged into it.`}</div></section>`;
    const rows=list.map((m,i)=>{
      const has=built.has(m.key), busy=state.mergeBuilding===m.sha;
      const action=has?"Open":live?(busy?"Mapping…":"Map it"):"How to open";
      return `<button class="mergeRow ${has?"built":""} ${state.mergeHelp===m.sha?"on":""}" data-merge="${esc(m.sha)}" data-mkey="${esc(m.key)}" data-mi="${i}" ${busy?"disabled":""}>
        <span class="mr-top">${m.pr?`<b class="mr-pr">#${m.pr}</b>`:""}<b class="mr-br">${esc(mergeName(m))}</b><em class="mr-act">${action}</em></span>
        ${has&&pairOf.get(m.key)?.risk?`<span class="mr-risk">${riskChips(pairOf.get(m.key).risk)}</span>`:""}
        ${m.title&&m.title!==mergeName(m)?`<span class="mr-title">${esc(m.title)}</span>`:""}
        <span class="mr-meta">${esc(m.author)} · ${esc(ago(m.date))} · ${plural(m.files,"file")} <i class="plus">+${m.added}</i> <i class="minus">−${m.removed}</i></span></button>`
        +(state.mergeHelp===m.sha?`<div class="mergeHelp">Run this in the repository, then reopen this map: Keel maps the branch just before and just after each merge.
          <pre class="reviewCommand">keel merges . --branch ${esc(into==="this branch"?"HEAD":into)} --last ${i+1}</pre>
          Or serve the map with <code>keel analyze . --serve</code> to map a merge with one click.</div>`:"");
    }).join("");
    return `<section class="merges">${pick||`<small>Recent merges into <b>${esc(into)}</b></small>`}
      <div class="note">Select a pull request to review its changes and issues here.</div>
      ${state.mergeError?`<div class="callout red">${esc(state.mergeError)}</div>`:""}
      ${state.mergeBuilding?`<div class="buildBar"><i></i></div><div class="note" data-build-stage>Mapping the branch before and after this merge…</div>`:""}
      <div class="mergeRows">${rows}</div></section>`;
  }
  async function openMerge(el,city){
    const sha=el.dataset.merge, key=el.dataset.mkey;
    if((G.reviews||[]).some(p=>p.key===key))return openPair(key,city);
    if(!state.refs){state.mergeHelp=state.mergeHelp===sha?null:sha;return refreshReviews()}
    state.mergeBuilding=sha;state.mergeError="";refreshReviews();
    const poll=setInterval(async()=>{try{const s=await (await fetch("/__keel/compare/status")).json();
      if(s.busy)for(const el of document.querySelectorAll("[data-build-stage]"))el.textContent=`${s.text[0].toUpperCase()+s.text.slice(1)}${s.done!=null&&s.total?` · ${s.done} of ${s.total}`:""} · ${Math.round(Date.now()/1000-s.started)}s`;}catch{}},700);
    try{
      const res=await fetch("/__keel/compare",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({merge:sha,into:state.mergesRef||(state.liveMerges??G.merges??[])[0]?.into||""})});
      const pair=await res.json();
      if(!res.ok)throw new Error(pair.error||"The comparison failed.");
      openPair(pair.key,city);
    }catch(e){state.mergeError=e.message;state.mergeBuilding=null;refreshReviews()}
    finally{clearInterval(poll)}
  }
  // The comparison in plain words: what came in, what it changed, what that reaches, what to check.
  function story(d,changed,affected,tests,related,introduced){
    const m=d.merge;
    const kindList=(arr)=>{const c={};for(const n of arr)c[n.k]=(c[n.k]||0)+1;
      return Object.entries(c).sort((a,b)=>b[1]-a[1]).slice(0,4).map(([k,n])=>plural(n,(KINDS[k]?.label||k).toLowerCase())).join(", ")};
    const by=(ch)=>changed.filter(n=>n.change===ch).length;
    const doors=[...new Set([...changed,...affected].filter(n=>n.k==="endpoint"||n.k==="page"))];
    // Count from the same PR review as the issue box above, so both say the same numbers.
    const review=window.keelChange?.review;
    const sec=review?review.filter(x=>x.category==="security"):related.filter(f=>f.category==="security");
    const fresh=review?review.filter(x=>x.fresh):related.filter(f=>introduced.has(f.id));
    const head=m?`<div class="st-head">${m.pr?`<span class="mr-pr">#${m.pr}</span>`:""}<b>${esc(mergeName(m))}</b>${m.into?`<span class="st-into">into ${esc(m.into)}</span>`:""}</div>
        ${m.title&&m.title!==mergeName(m)?`<div class="st-title">${esc(m.title)}</div>`:""}
        <div class="st-meta">${esc(m.author||"")}${m.date?` · merged ${esc(ago(m.date))}`:""} · ${plural(m.files||0,"file")} <i class="plus">+${m.added||0}</i> <i class="minus">−${m.removed||0}</i></div>`
      :`<div class="st-head"><b>${esc(d.base)}</b><span class="st-into">→ ${esc(d.head||"working tree")}</span></div>`;
    const lines=!changed.length?`<p><span class="st-n">1</span><span>No mapped code changed: the edits are in files Keel does not map (docs, config or assets). Nothing to rerun.</span></p>`:[
      changed.length?`<p><span class="st-n">1</span><span>${m?"This merge":"This change"} touched <b>${plural(changed.length,"part")} of the code</b>: ${kindList(changed)}.
        ${[by("added")&&`${by("added")} new`,by("modified")&&`${by("modified")} edited`,by("removed")&&`${by("removed")} removed`].filter(Boolean).join(", ")}.</span></p>`
        :`<p><span class="st-n">1</span><span>No mapped code changed: the edits are in files Keel does not map (docs, config or assets).</span></p>`,
      `<p><span class="st-n">2</span><span>${affected.length?`It reaches <b>${plural(affected.length,"more part")}</b> that use the changed code (${kindList(affected)}). These can behave differently even though nobody edited them.`
        :changed.length?"Nothing else in the code calls the changed parts, so the effect stays inside them.":"Nothing else is affected."}</span></p>`,
      doors.length?`<p><span class="st-n">3</span><span>Screens and API requests that go through it: ${doors.slice(0,5).map(n=>`<button class="linkish" data-id="${esc(n.id)}">${esc(shortName(n))}</button>`).join(", ")}${doors.length>5?` and ${doors.length-5} more`:""}.</span></p>`:"",
      `<p class="${tests.length?"":"warn"}"><span class="st-n">${doors.length?4:3}</span><span>${tests.length?`<b>${plural(tests.length,"test")}</b> ${tests.length===1?"goes":"go"} through this code: rerun them before shipping.`:"<b>No test</b> goes through this code: check it by hand, or add a test."}</span></p>`,
      `<p class="${fresh.length||sec.length?"warn":""}"><span class="st-n">${doors.length?5:4}</span><span>${fresh.length?`<b>${plural(fresh.length,"new issue")}</b> came in with it`:"No new issues came in with it"}${sec.length?`; <b>${plural(sec.length,"security issue")}</b> ${sec.length===1?"is":"are"} in the code it touches`:""}.</span></p>`,
    ].join("");
    return `<section class="story">${head}<div class="st-lines">${lines}</div>
      ${changed.length?`<button class="btn primary st-3d" data-pronly>${state.prOnly?"Show the full map again":"Show only this change"}</button>`:""}</section>`;
  }
  // The impact report: one card per area (security, speed, reliability, API, data, tests, code quality)
  const RISK={high:"High risk",medium:"Medium risk",low:"Low risk"};
  function riskChips(r){
    if(!r)return "";
    const c=r.counts||{};
    return `<span class="riskChip r-${r.level}">${RISK[r.level]}</span>`
      +(c.security?`<span class="miniChip bad" title="security">⛨ ${c.security}</span>`:"")
      +(c.performance?`<span class="miniChip warn" title="slower requests or performance issues">⚡ ${c.performance}</span>`:"")
      +(c.reliability?`<span class="miniChip warn" title="reliability">⚠ ${c.reliability}</span>`:"")
      +(c.untested?`<span class="miniChip" title="changed parts without a test">untested ${c.untested}</span>`:"");
  }
  function impactReport(d){
    const im=d.impact;
    if(!im)return "";
    const node=id=>byId.get(id), name=id=>{const n=node(id);return n?shortName(n):id.split(/[:#.]/).pop()};
    const link=id=>node(id)?`<button class="linkish" data-id="${esc(id)}">${esc(name(id))}</button>`:`<code>${esc(name(id))}</code>`;
    const links=(ids,max=8)=>ids.slice(0,max).map(link).join(", ")+(ids.length>max?` and ${ids.length-max} more`:"");
    const issue=f=>`<button class="reviewFinding" data-fid="${esc(f.id)}"><small>${esc(f.severity)}${f.node&&node(f.node)?` · ${esc(name(f.node))}`:""}</small>${esc(f.title).replace(/`([^`]+)`/g,"<code>$1</code>")}</button>`;
    const fixedLine=arr=>arr?.length?`<p class="im-good">${plural(arr.length,"issue")} fixed: ${arr.slice(0,3).map(f=>esc(f.title)).join("; ")}${arr.length>3?"…":""}</p>`:"";
    const card=(key,icon,title,tone,headline,body,open=false)=>`<details class="imCard ${tone}" data-im="${key}" ${(state.openImpact?.[key]??open)?"open":""}>
      <summary><span class="im-dot"></span><span class="im-ic">${icon}</span><b>${title}</b><span class="im-sum">${headline}</span></summary><div class="im-body">${body||'<p class="muted">Nothing to report.</p>'}</div></details>`;
    const s=im.security, p=im.performance, r=im.reliability, a=im.api, da=im.data, t=im.tests, q=im.quality;
    const secHigh=s.new.filter(f=>f.severity==="high").length;
    const ch=G.architecture?.changes;
    const where=x=>x.file?`<small class="muted">${esc(x.file)}${x.line?":"+x.line:""}</small>`:"";
    const user=u=>(u.unit&&node(u.unit)?link(u.unit):`<code>${esc(u.name)}</code>`)+(u.file?` <small class="muted">${esc(u.file)}${u.line?":"+u.line:""}</small>`:"");
    const contract=c=>`<div class="imContract ${c.level}"><small>${c.level==="breaking"?"Breaking":"Risky"} · ${esc(c.kind)} · ${esc(c.name)}</small><b>${esc(c.title)}</b><span>${esc(c.detail)} ${where(c)}</span>`
      +(c.consumers.length?`<span>Used by ${c.consumers.slice(0,4).map(user).join(", ")}${c.consumers.length>4?` and ${c.consumers.length-4} more`:""}</span>`:`<span class="muted">No user found in the mapped repositories.</span>`)
      +(c.tests.length?`<span>Tests to run: ${c.tests.slice(0,6).map(t=>`<code>${esc(t)}</code>`).join(", ")}</span>`:"")
      +(c.resource?`<button class="linkish" data-architecture="${esc(c.resource)}">Show in architecture</button>`:"")+`</div>`;
    const contracts=ch?card("contracts","⇆","Contracts and schema",ch.counts.breaking?"bad":ch.counts.risky?"warn":ch.resources.length?"neutral":"ok",
      ch.counts.breaking?plural(ch.counts.breaking,"breaking change")+(ch.counts.risky?` · ${ch.counts.risky} risky`:""):ch.counts.risky?plural(ch.counts.risky,"risky migration or schema change"):ch.resources.length?`${plural(ch.resources.length,"contract, table or channel")} changed, nothing breaking`:"No contract, table or channel changed",
      ch.checks.map(contract).join("")
      +(ch.resources.length?`<p>${[ch.counts.added&&`${ch.counts.added} added`,ch.counts.changed&&`${ch.counts.changed} changed`,ch.counts.removed&&`${ch.counts.removed} removed`].filter(Boolean).join(", ")}: ${ch.resources.slice(0,12).map(r=>`<code title="${esc(r.change)}">${esc(r.name)}</code>`).join(", ")}${ch.resources.length>12?"…":""}</p>`:"")
      +(ch.checks.length?`<p class="muted">Users and tests come from the mapped repositories. Clients and services outside them are not visible here.</p>`:""),ch.counts.breaking>0):"";
    const cards=contracts+[
      card("security","⛨","Security",s.authRemoved.length||secHigh?"bad":s.new.length?"warn":"ok",
        s.authRemoved.length?`Sign-in check removed from ${plural(s.authRemoved.length,"endpoint")}`:s.new.length?`${plural(s.new.length,"new security issue")}`:"No new security issues",
        (s.authRemoved.length?`<p class="im-bad">Anyone may now reach these without the check that was there before:</p><ul>${s.authRemoved.map(x=>`<li>${link(x.id)} lost <code>${x.removed.map(esc).join("</code>, <code>")}</code></li>`).join("")}</ul>`:"")
        +(s.new.length?`<p>Came in with this change:</p>${s.new.map(issue).join("")}`:"")
        +(s.newEndpoints.length?`<p>New endpoints: check each one needs sign-in and checks its input: ${links(s.newEndpoints)}</p>`:"")
        +(s.newServices.length?`<p>Now sends data to: <b>${s.newServices.map(esc).join(", ")}</b>. Check what is sent and that keys are not in the code.</p>`:"")
        +(s.existing.length?`<p>Already there, in code this change touches:</p>${s.existing.map(issue).join("")}`:"")+fixedLine(s.fixed)),
      card("performance","⚡","Performance",p.slower.length||p.new.length?"warn":"ok",
        p.slower.length?`${plural(p.slower.length,"request")} do${p.slower.length===1?"es":""} more work`:p.new.length?plural(p.new.length,"new performance issue"):p.reached?`No request got heavier (${plural(p.reached,"request")} checked)`:"No request runs this code",
        (p.slower.length?`<p>Database calls and outside services each request reaches, before → after:</p><ul>${p.slower.map(x=>`<li>${link(x.id)}${x.new?' <span class="chg added">new</span>':""}: ${x.db[0]!==x.db[1]?`database ${x.new?"":x.db[0]+" → "}<b>${x.db[1]}</b>`:""}${x.kv[0]!==x.kv[1]?` · cache ${x.new?"":x.kv[0]+" → "}<b>${x.kv[1]}</b>`:""}${x.ext.length?` · now waits on <b>${x.ext.map(esc).join(", ")}</b>`:""}</li>`).join("")}</ul>`:"")
        +(p.new.length?`<p>Came in with this change:</p>${p.new.map(issue).join("")}`:"")
        +(p.existing.length?`<p>Already there, in code this change touches:</p>${p.existing.map(issue).join("")}`:"")+fixedLine(p.fixed)
        +(p.reached?`<p class="muted">Counted from the code, not measured: open a request and use <b>Load</b> to see what it can handle.</p>`:"")),
      card("reliability","⚠","Reliability",r.missing.length?"bad":r.new.length?"warn":"ok",
        r.missing.length?`Calls ${plural(r.missing.length,"API address")} the server does not have`:r.new.length?plural(r.new.length,"new reliability issue"):"No new failure points found",
        (r.missing.length?`<p class="im-bad">The app calls these, but no server route answers them: they will fail.</p><p>${links(r.missing)}</p>`:"")
        +(r.new.length?r.new.map(issue).join(""):"")+fixedLine(r.fixed)),
      card("api","⇄","API and screens",a.removed.length?"warn":"neutral",
        a.added.length||a.modified.length||a.removed.length||a.screens.length?[a.added.length&&`${a.added.length} new`,a.modified.length&&`${a.modified.length} changed`,a.removed.length&&`${a.removed.length} removed`].filter(Boolean).join(", ")+(a.added.length||a.modified.length||a.removed.length?" endpoints":"")+(a.screens.length?`${a.added.length||a.modified.length||a.removed.length?" · ":""}${plural(a.screens.length,"screen")} affected`:""):"No endpoint or screen affected",
        (a.added.length?`<p>New: ${links(a.added)}</p>`:"")+(a.modified.length?`<p>Changed: ${links(a.modified)}</p>`:"")
        +(a.removed.length?`<p class="im-bad">Removed: ${links(a.removed)}. Apps or other services that still call them will get errors.</p>`:"")
        +(a.screens.length?`<p>Screens that run this code: ${links(a.screens)}</p>`:"")),
      card("data","▤","Data",da.tables.removed.length||da.tables.modified.length?"warn":"neutral",
        da.tables.added.length||da.tables.modified.length||da.tables.removed.length?`Table shape changed: ${[...da.tables.added,...da.tables.modified,...da.tables.removed].slice(0,3).map(esc).join(", ")}`:da.writes.length?`Writes to ${da.writes.slice(0,3).map(esc).join(", ")}${da.writes.length>3?"…":""}`:da.reads.length?`Reads ${da.reads.slice(0,3).map(esc).join(", ")}`:"No database table touched",
        (da.tables.added.length?`<p>New tables: <b>${da.tables.added.map(esc).join(", ")}</b></p>`:"")
        +(da.tables.modified.length?`<p class="im-bad">Changed tables: <b>${da.tables.modified.map(esc).join(", ")}</b>. Check the migration runs before the new code.</p>`:"")
        +(da.tables.removed.length?`<p class="im-bad">Removed tables: <b>${da.tables.removed.map(esc).join(", ")}</b>. Data in them is lost unless it was moved.</p>`:"")
        +(da.writes.length?`<p>The changed code writes to: <b>${da.writes.map(esc).join(", ")}</b></p>`:"")
        +(da.reads.length?`<p>${da.writes.length?"…and reads":"The changed code reads"}: <b>${da.reads.map(esc).join(", ")}</b></p>`:"")),
      card("tests","✓","Tests",!t.code?"neutral":t.untestedCount/t.code>0.5?"warn":t.untestedCount?"neutral":"ok",
        !t.code?"No code to test":t.untestedCount?`${t.untestedCount} of ${plural(t.code,"changed part")} have no test`:`Every changed part has a test`,
        (t.rerun?`<p><b>${plural(t.rerun,"test")}</b> go through this change: rerun them.</p>`:"")
        +(t.untested.length?`<p>No test runs these yet:</p><p>${links(t.untested,12)}</p>`:"")),
      card("quality","✎","Code quality",q.new.length?"neutral":"ok",
        q.new.length?plural(q.new.length,"new readability issue"):"No new readability issues",
        (q.new.length?q.new.map(issue).join(""):"")+fixedLine(q.fixed)),
    ].join("");
    const rk=im.risk;
    return `<section class="impact"><div class="im-risk r-${rk.level}"><b>${RISK[rk.level]}</b><span>${rk.why.length?esc(rk.why.join(" · ")):"Nothing worrying found in security, speed, reliability, data or tests."}</span></div>
      <div class="grp">Impact</div>${cards}<p class="note im-note">Static checks of the code, not a test run: they point at what to review.</p></section>`;
  }
  function changeByFloor(changed){
    const floors={};for(const n of changed)(floors[n.layer]??=[]).push(n);
    return Object.keys(floors).sort((a,b)=>a-b).map(l=>`<div class="grp" style="color:${floorColor(+l)}">${+l+1} · ${esc(LAYERS[l]?.name||"")} <span class="tag">${floors[l].length}</span></div>`
      +floors[l].map(n=>row(n)).join("")).join("");
  }
  function comparisonPicker(){
    if(G.meta.staticDemo && !G.diff)return `<section class="reviewPicker">
      <p>This public example has no Git history attached.</p>
      <a class="btn" href="../insights/?view=city&amp;mode=changes">Review the checkout PR ↗</a>
      <p>To compare your own branches, run <code>keel analyze . --serve</code> in your repository.</p></section>`;
    if(!G.meta.staticDemo)loadRefs();
    const pairs=(G.reviews||[]).filter(p=>!p.merge);
    const base=state.baseChoice||pairs[0]?.base;
    const options=(items,value)=>[...new Set(items)].map(name=>
      `<option ${name===value?"selected":""}>${esc(name)}</option>`).join("");
    const bp=pairs.filter(p=>p.base===base);
    const saved=pairs.length?`<section class="reviewPicker">${state.refs?"<small>Comparisons already built</small>":""}
      <label>Before<select data-review-base>${options(pairs.map(p=>p.base),base)}</select></label>
      <label>After<select data-review-head>${options(bp.map(p=>p.head),state.headChoice)}</select></label>
      <button class="btn ${state.refs?"quiet":""}" data-review>Open comparison</button></section>`:"";
    const two=livePicker()+saved+(state.refs||pairs.length?"":`<div class="note">Serve the map with <code>keel analyze . --serve</code> to compare any two branches here, or build comparisons in a terminal:</div>
      <pre class="reviewCommand">keel branches . --base main --head feature-a</pre>`);
    return mergeList()+`<details class="compareTwo" ${state.openTwo?"open":""}><summary>Compare any two branches</summary>${two}</details>`;
  }
  function reviewPanel(){
    const d=G.diff;
    if(!d)return comparisonPicker();
    const picker=d.key?`<a class="reviewBack" data-review-back href="${esc(reviewUrl())}">← All merges and branches</a>`:"";
    const changed=d.changed.map(id=>byId.get(id)).filter(Boolean);
    const affected=d.impacted.map(id=>byId.get(id)).filter(Boolean);
    const touched=new Set([...d.changed,...d.impacted]);
    const tests=[...changed,...affected].filter(n=>n.k==="test"&&n.change!=="removed");
    const introduced=new Set(d.newFindings||[]);
    const related=findings.filter(f=>touched.has(f.node)||touched.has(f.cause)||introduced.has(f.id));
    const filters={changed,affected,tests,issues:related,new:related.filter(f=>introduced.has(f.id)),security:related.filter(f=>f.category==="security")};
    const key=state.reviewFilter||"changed";
    const labels={changed:"Changed",affected:"Affected",tests:"Tests to rerun",issues:"Related issues",new:"New issues",security:"Security"};
    const content=["issues","new","security"].includes(key)?filters[key].map(f=>
      `<button class="reviewFinding" data-fid="${esc(f.id)}"><small>${esc(f.category)} · ${esc(f.severity)}${introduced.has(f.id)?" · new":""}</small>${esc(f.title)}</button>`).join(""):filters[key].map(n=>row(n)).join("");
    const securityReported=findings.some(f=>f.category==="security");
    const hints={changed:"code edited in this change",affected:"code that uses the edited code",tests:"tests that go through it",issues:"issues in the code it touches",new:"issues that came in with it",security:"security issues in the code it touches"};
    return picker+"<keel-pr-issues></keel-pr-issues>"+story(d,changed,affected,tests,related,introduced)+impactReport(d)+'<button class="btn" data-swipe>Compare architecture</button>'
      +(key==="changed"&&!state.reviewFilter?`<div class="grp">What changed, floor by floor</div>${changeByFloor(changed)||'<div class="note">No mapped code changed.</div>'}`:"")
      +`<section class="reviewSummary"><small>Lists</small>
      <div class="reviewFilters">${Object.entries(labels).map(([k,label])=>`<button data-review-filter="${k}" aria-pressed="${k===key&&!!state.reviewFilter}" title="${hints[k]}">${label}<small>${hints[k]}</small><b>${k==="security"&&!securityReported?"—":filters[k].length}</b></button>`).join("")}</div>
      </section>`+beforeAfter(d)+(state.reviewFilter?`<div class="grp">${labels[key]}</div>`+(content||`<div class="note">${key==="security"&&!securityReported?"No security results supplied. Security status is unknown.":"No matching entries in this comparison."}</div>`):"");
  }
  function pickerChange(e){
    const el=e.target;
    if(el.matches("[data-review-base]")){state.baseChoice=el.value;state.headChoice=null;refreshReviews()}
    if(el.matches("[data-review-head]"))state.headChoice=el.value;
    if(el.matches("[data-live-base]"))state.liveBase=el.value;
    if(el.matches("[data-live-head]"))state.liveHead=el.value;
    if(el.matches("[data-merge-ref]"))loadMerges(el.value);
  }
  function pickerClick(e){
    const root=e.currentTarget, city=!!root.closest("#city");
    const mr=e.target.closest("[data-merge]");
    if(mr)return openMerge(mr,city);
    if(e.target.closest("[data-build]"))return buildComparison(root,city);
    if(e.target.closest(".compareTwo>summary"))state.openTwo=!e.target.closest(".compareTwo").open;
    if(e.target.closest("[data-swap]")){
      [state.liveBase,state.liveHead]=[root.querySelector("[data-live-head]").value,root.querySelector("[data-live-base]").value];
      refreshReviews();
    }
    if(e.target.closest("[data-review]")){
      const pair=G.reviews.find(p=>!p.merge&&p.base===root.querySelector("[data-review-base]").value&&p.head===root.querySelector("[data-review-head]").value);
      if(pair)openPair(pair.key,city);
    }
  }
  $("#list").addEventListener("change",pickerChange);
  $("#list").addEventListener("click",pickerClick);
  window.keelReviews={comparisonPicker,pickerClick,pickerChange,reviewUrl};
  const priorityRank={high:3,medium:2,low:1};
  const priorities=[...liveFindings].sort((a,b)=>priorityRank[b.severity]-priorityRank[a.severity]||
    (b.endpoints?.length||0)-(a.endpoints?.length||0));
  function triage(){
    const gaps=cov?.endpoints?cov.endpoints.total-cov.endpoints.covered:null;
    const urgent=priorities.filter(f=>f.severity==="high").length;
    return `<section class="triage">
      ${G.architecture?'<button data-architecture>Explore architecture →<small>Repositories, data, messaging, contracts and infrastructure</small></button>':""}
      <button data-goto="issues"><b>${urgent}</b> high priority</button>
      <button data-goto="tests"><b>${gaps??"—"}</b> APIs without linked tests</button>
      <button data-goto="impact">${G.diff?`<b>${G.diff.changed.length}</b> changed · ${G.diff.impacted.length} affected`:G.reviews?.length?"Compare saved branches →":"Changes · no base loaded"}</button>
      <h3>Review first</h3>
      ${priorities.slice(0,3).map(f=>`<button data-fid="${esc(f.id)}"><small>${esc(f.severity)} · ${esc(f.category)}</small>${md(f.title)}
        <small>${esc(f.file?.split("/").at(-1)||"")}${f.endpoints?.length?" · "+f.endpoints.length+" linked APIs":""}</small></button>`).join("")||"<p>No product findings supplied.</p>"}
    </section>`;
  }
  // Keep imported reports in this tab only. Never interpolate report text as markup.
  let monitorPage = "Traffic", imported = [], importStatus = "";
  const monitorPages = ["Traffic","Traces","Releases","Security"];
  function monitor() {
    const rt = G.runtime, routes = (rt?.routes || []).filter(r=>byId.has(r.id));
    let html = '<div class="monitorNav">' + monitorPages.map(p=>
      `<button data-monitor="${p}" aria-pressed="${p===monitorPage}">${p}</button>`).join("") + '</div>';
    if(G.meta.example) html += '<div class="note">Sample data · simulated shop activity</div>';
    if (monitorPage==="Security") {
      html += `<div class="note"><strong>Import a SARIF report</strong><p>Review an existing report from your team. Files stay in this tab. Refresh to clear.</p>
        <input type="file" aria-label="Select SARIF report" id="reportFile" accept=".json,.sarif" />
        <p role="status">${esc(importStatus)}</p></div>`;
      for (const x of imported) {
        html += `<details class="note"><summary>${esc(x.level)} · ${esc(x.rule)}</summary>
          <p>${esc(x.message)}</p><strong>Recommended action</strong><p>${esc(x.help)}</p>
          ${x.unit ? row(x.unit,"Source",'data-dtab="code"',x.file+" · "+x.line) : "No matching source unit"}</details>`;
      }
      return html;
    }
    if(monitorPage==="Releases"){
      const items=G.history||[];
      if(!items.length)return html+'<div class="note">Compare releases by passing ordered Git references.<p><code>keel analyze . --history v1.0.0 v1.1.0</code></p></div>';
      for(const [i,item] of items.entries()){
        const prev=items[i-1], before=new Set(prev?.endpoints), now=new Set(item.endpoints);
        const changes=prev?[...item.endpoints.filter(x=>!before.has(x)).map(x=>"+ "+x),
          ...prev.endpoints.filter(x=>!now.has(x)).map(x=>"− "+x)]:[];
        const delta=(a,b)=>b==null||a===b?"":` (${a>b?"+":""}${a-b})`;
        html+=`<div class="grp">${esc(item.label)}</div><div class="note">${["units","links","issues"].map(k=>item[k]+" "+k+delta(item[k],prev?.[k])).join(" · ")}
          <p>${item.endpoints.length} APIs${delta(item.endpoints.length,prev?.endpoints.length)}</p>
          ${item.layers?.map((n,j)=>esc(G.meta.layers[j]?.name)+" · "+n+delta(n,prev?.layers?.[j])).join("<br>")||""}
          ${changes.length?`<details><summary>${changes.length} API changes</summary>${changes.map(esc).join("<br>")}</details>`:""}</div>`;
      }
      return html;
    }
    if(!rt) return html+`<div class="note"><strong>No traffic connected</strong><p>Import server spans or HTTP logs with a known sample duration.</p>
      <code>keel analyze . --telemetry traces.json --window-seconds 300</code>
      <p>For a rolling five-minute view, send OTLP HTTP JSON to the local receiver at /v1/traces.</p>
      <code>keel watch . --otlp-port 4318</code></div>`;
    html+=`<div class="note">${rt.live?"Live · rolling five minutes":"Recorded traffic"}${rt.truncated?" · partial sample":""} · ${rt.skipped} unmatched or invalid records</div>`;
    if(monitorPage==="Traces"){
      for(const [label,group] of [["Failed",rt.replay],["No observed errors",rt.successful]]){
        html+='<div class="grp">'+label+'</div>';
        if(!group?.length)html+='<div class="note">No matching trace IDs in this sample.</div>';
        for(const [i,steps] of (group||[]).entries()){
          html+=`<details class="note"><summary>Trace ${i+1} · ${steps.length} recorded calls</summary>`+
            steps.filter(s=>byId.has(s.id)).map(s=>row(byId.get(s.id),esc(s.ms)+" ms",'data-dtab="load"', "+"+s.start+" ms · "+(s.error?"Failed ":"")+s.status)).join("")+"</details>";
        }
      }
      return html;
    }
    html+='<div class="note">Select a route to compare measured latency with its load model. Add <code>--calibration points.json</code> for measured load tests.</div>';
    const groups = new Map();
    for(const r of routes){
      const n=byId.get(r.id),key=[n.server,n.group || n.file].filter(Boolean).join(" / ") || "Other routes";
      if(!groups.has(key))groups.set(key,{key,failed:0,rows:[]});
      const g=groups.get(key);g.rows.push(r);g.failed+=r.failed;
    }
    if(!groups.size)html+='<div class="note">Waiting for traffic matching mapped endpoints.</div>';
    for(const g of [...groups.values()].sort((a,b)=>b.failed-a.failed)){
      html+=`<div class="grp">${esc(g.key)} · ${g.failed} errors</div>`;
      for(const r of g.rows){
        const summary=Object.entries(r.errors).map(([status,count])=>status+" × "+count).join(", ");
        html+=row(byId.get(r.id),esc(r.p95)+" ms p95",'data-dtab="load"',r.count+" calls · "+(summary||"no errors"));
      }
    }
    return html;
  }
  $("#list").addEventListener("click",event=>{
    const page=event.target.closest("[data-monitor]")?.dataset.monitor;
    if(!monitorPages.includes(page))return;
    monitorPage=page;renderList();$("#list").scrollTop=0;
    $("#list [aria-pressed=true]")?.focus();
  });
  let importVersion=0;
  $("#list").addEventListener("change",async event=>{
    if(event.target.id!=="reportFile")return;
    const file=event.target.files[0],version=++importVersion;
    if(!file)return;
    try{
      if(file.size>10000000)throw Error();
      const doc=JSON.parse(await file.text());
      if(version!==importVersion)return;
      const files=new Map(),rows=[];
      for(const n of nodes){
        if(!n.file||n.change==="removed")continue;
        if(!files.has(n.file))files.set(n.file,[]);
        files.get(n.file).push(n);
      }
      for(const run of doc.runs){
        const rules=new Map((run.tool?.driver?.rules||[]).map(r=>[r.id,r]));
        for(const result of run.results||[]){
          const loc=result.locations?.[0]?.physicalLocation;
          const file=String(loc?.artifactLocation?.uri||"").replace(/^\.\//,"");
          const line=loc?.region?.startLine;
          const unit=Number.isInteger(line)?files.get(file)?.filter(n=>n.line<=line&&line<=(n.endLine||n.line))
            .sort((a,b)=>(a.endLine-a.line)-(b.endLine-b.line))[0]:null;
          const rule=rules.get(result.ruleId);
          rows.push({unit,file,line,level:result.level||rule?.defaultConfiguration?.level||"warning",
            rule:result.ruleId||"Finding",message:result.message?.text||result.message?.markdown||"See original report.",
            help:rule?.help?.text||rule?.help?.markdown||"Review the affected code with its owner and verify the fix with the original reporting tool."});
        }
      }
      imported=rows;
      importStatus=rows.length+" findings · "+rows.filter(x=>x.unit).length+" linked to source";
    }catch{
      if(version!==importVersion)return;
      imported=[];importStatus="Choose a valid SARIF JSON file up to 10 MB.";
    }
    if(state.tab==="evidence")renderList();
  });

  function renderList() {
    if(state.tab==="routes" && window.routeList) return window.routeList();
    let html = "";

    if (state.tab === "work") html = work(state.q || "");
    else if (state.q && state.tab !== "people") {
      const hits = nodes.filter(matches).sort((a, b) => a.name.toLowerCase().indexOf(state.q) - b.name.toLowerCase().indexOf(state.q) || b.degree - a.degree).slice(0, 80);
      html = group(`${hits.length >= 80 ? "first 80" : hits.length} matches`, hits, (n) => row(n, `<span>${n.layer + 1} ${esc(LAYERS[n.layer]?.name ?? "")}</span>`));
    } else if (state.tab === "brief") {
      const high = liveFindings.filter((f) => f.severity !== "low").length;
      html = (LIBRARY ? libraryCards() : `<div class="bento">
          ${card("API endpoints", counts.endpoint || 0, `${counts.page || 0} screens use them`, "explore", { mint: true })}
          ${cov ? card("API test reach", `${fmtPct(cov.endpoints)}%`, `${cov.tests} tests`, "tests", { color: fmtPct(cov.endpoints) >= 80 ? STATE.ok : STATE.medium }) : ""}
          ${card("Priority issues", high, `${liveFindings.length} found in total`, "issues", { color: high ? STATE.medium : STATE.ok })}
          ${card("Database tables", counts.table || 0, `${counts.external || 0} outside services`, "explore")}
        </div>`) + `
        ${triage()}`
        + (G.brief || []).map((b) => `<div class="brief ${TONE[b.tone]}" data-goto="${BRIEF_GOTO[b.key] || (CAT[b.key] ? "issues" : "explore")}" data-cat="${CAT[b.key] ? b.key : ""}">
            <h4>${esc(b.title)}</h4><p>${mdb(b.summary ?? b.text ?? "")}</p>${briefPoints(b.points || [])}</div>`).join("");
    } else if (state.tab === "explore") {
      html = `<div class="seg">${[["api", "API flows"], ["screens", "Screens"], ["data", "Data"]].map(([k, l]) => `<button data-explore="${k}" class="${state.explore === k ? "on" : ""}">${l}</button>`).join("")}</div>`;
      if (state.explore === "api") {
        const eps = nodes.filter((n) => n.k === "endpoint" || n.k === "missing_endpoint");
        const watch = (G.config?.watch || []).map((w) => ({ w, n: eps.find((e) => e.name === w.endpoint || e.path === w.endpoint || e.id === w.endpoint) })).filter((x) => x.n);
        const groups = {};
        for (const e of eps) (groups[e.k === "missing_endpoint" ? "⚠ missing on the server" : (e.group || "").split(".").pop()] ??= []).push(e);
        const C = G.callers;
        const reasons = C?.endpoints ? Object.values(C.reasons || {}).sort((a, b) => b.count - a.count) : [];
        html += `<div class="note">Click an endpoint to trace it from <b>screen → API → server → data</b>. <b>Walk through</b> then steps through every function in order.</div>`
          + (reasons.length ? `<div class="note"><b>${C.linked} of ${C.endpoints} endpoints (${Math.round(100 * C.linked / C.endpoints)}%) have a front-end caller.</b> Why the others have none:<ul>${reasons.map((r) => `<li>${r.count}: ${esc(r.label)}</li>`).join("")}${C.unresolvedCalls ? `<li class="dim">${C.unresolvedCalls} front-end calls build their URL in a way keel could not follow</li>` : ""}</ul></div>` : "")
          + (watch.length ? group("★ watched flows", watch.map((x) => x.n), (n) => row(n, "", "", watch.find((x) => x.n === n).w.name)) : "")
          + Object.keys(groups).sort().map((g) => group(g, groups[g].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)))).join("");
      } else if (state.explore === "screens") {
        const pages = nodes.filter((n) => n.k === "page");
        html += [...new Set(pages.map((p) => p.app || "app"))].sort().map((a) => group(`${a} app`, pages.filter((p) => (p.app || "app") === a).sort((x, y) => x.name.localeCompare(y.name)),
          (n) => row(n, `<span>${esc(n.file.split("/").slice(-2, -1)[0] || "")}</span>`))).join("");
      } else {
        const rw = (n) => `<span>${inOf(n.id, "reads").length}r · ${inOf(n.id, "writes").length}w</span>`;
        html += group("Database tables", nodes.filter((n) => n.k === "table").sort((a, b) => a.name.localeCompare(b.name)), (n) => row(n, rw(n)))
          + group("Background jobs", nodes.filter((n) => n.k === "job")) + group("Outside services", nodes.filter((n) => n.k === "external"), (n) => row(n, `<span>${inc.get(n.id).length} callers</span>`));
      }
    } else if (state.tab === "tests") {
      if (!cov) html = `<div class="note">No tests found.</div>`;
      else {
        // filters: the cards and chips narrow the lists so a team can find what to test next
        const risk = (n) => untestedRisk.get(n.id) || { writes: [], external: [] };
        const untested = cov.untestedEndpoints.map((r) => byId.get(r.id)).filter(Boolean);
        const thin = cov.thinEndpoints.map((x) => byId.get(x)).filter(Boolean);
        const testsList = nodes.filter((n) => n.k === "test").sort((a, b) => (b.reach || 0) - (a.reach || 0));
        const F = {
          all: ["All", null],
          untested: ["Untested", untested.length],
          writes: ["Untested · changes data", untested.filter((n) => risk(n).writes.length).length],
          external: ["Untested · calls outside", untested.filter((n) => risk(n).external.length).length],
          thin: ["Only one test", thin.length],
          tests: ["The tests", testsList.length],
        };
        const tf = state.testFilter || "all";
        const show = (k) => tf === "all" || tf === k || (k === "untested" && (tf === "writes" || tf === "external"));
        // red only where it matters most: changes several tables, or changes data and calls an outside service
        const urgent = (n) => risk(n).writes.length >= 3 || (risk(n).writes.length && risk(n).external.length);
        const tagRisk = (n) => (risk(n).writes.length ? `<span class="tag ${urgent(n) ? "bad" : ""}">writes ${risk(n).writes.length}</span>` : "") + (risk(n).external.length ? `<span class="tag ${urgent(n) ? "bad" : ""}">ext</span>` : "");
        const focusIds = tf === "all" ? null : tf === "thin" ? thin : tf === "tests" ? testsList : untested.filter((n) => tf !== "writes" || risk(n).writes.length).filter((n) => tf !== "external" || risk(n).external.length);
        queueMicrotask(() => setListFocus(focusIds, tf === "tests"));
        const shownUntested = untested.filter((n) => tf !== "writes" || risk(n).writes.length).filter((n) => tf !== "external" || risk(n).external.length);
        const fcard = (label, value, sub, key, opts) => card(label, value, sub, "tests", opts).replace('data-goto="tests"', `data-tfilter="${key}"`).replace('class="card', `class="card ${tf === key ? "picked" : ""}`);
        html = `<div class="bento">${fcard(LIBRARY ? "Code a test reaches" : "API test reach", `${fmtPct(headCov())}%`, `${headCov().covered} of ${headCov().total} · show all`, "all", { mint: true })}
            ${fcard("Untested", untested.length, "View gaps", "untested", { color: untested.length ? STATE.high : STATE.ok })}</div>
          <div class="filters">${Object.entries(F).map(([k, [l, n]]) => `<button class="btn ${tf === k ? "on" : ""}" data-tfilter="${k}"><span>${l}</span>${n === null ? "" : "<b>" + n + "</b>"}</button>`).join("")}</div>`
          + (tf === "all" ? `<div class="note">${cov.measured ? "Measured line coverage plus static reach" : "Static reach"}: which code each test runs through. <span class="chipx" style="background:${STATE.high}">untested</span> markers indicate gaps in static reach. Select a marker or open the review list to see test ideas.</div>`
            + `<div style="padding:8px 0 4px">${meter("API endpoints", cov.endpoints)}${meter("Server code", cov.backend)}${meter("DB tables", cov.tables)}${meter("App screens", cov.frontend)}</div>`
            + (!cov.frontendTests && cov.frontend.total ? `<div class="callout">No tests for the web or mobile screens: a broken button is only caught by a person.</div>` : "") : "")
          + (show("untested") ? group(tf === "writes" ? "Untested · changes saved data" : tf === "external" ? "Untested · calls an outside service" : "Untested · riskiest first", shownUntested, (n) => row(n, tagRisk(n), 'data-dtab="tests"')) : "")
          + (show("thin") ? group("Only one test", thin, (n) => row(n, "", 'data-dtab="tests"')) : "")
          + (show("tests") ? group("Tests · by how much they cover", testsList, (n) => row(n, `<span>${n.reach || 0} units</span>`)) : "");
      }
    } else if (state.tab === "issues") {
      const cats = Object.keys(CAT);
      // severity and confidence filters; name-only guesses stay hidden unless asked for
      const base = findings.filter((f) => state.showGuesses || f.confidence !== "name-only");
      const guesses = findings.filter((f) => f.confidence === "name-only").length;
      const bySev = (f) => !state.sevFilter || f.severity === state.sevFilter;
      const shown = base.filter((f) => (!state.catFilter || f.category === state.catFilter) && bySev(f))
        .sort((a, b) => ({ high: 0, medium: 1, low: 2 })[a.severity] - ({ high: 0, medium: 1, low: 2 })[b.severity] || ({ exact: 0, likely: 1, "name-only": 2 })[a.confidence || "likely"] - ({ exact: 0, likely: 1, "name-only": 2 })[b.confidence || "likely"]);
      // severity chart: one bar, a segment per severity; click a segment to show only that severity
      const inCat = base.filter((f) => !state.catFilter || f.category === state.catFilter);
      const sevN = ["high", "medium", "low"].map((v) => [v, inCat.filter((f) => f.severity === v).length]);
      const sevChart = `<div class="sevChart" role="group" aria-label="Issues by severity">
        <div class="sevBar">${sevN.filter(([, n]) => n).map(([v, n]) => `<button data-sev="${state.sevFilter === v ? "" : v}" class="${state.sevFilter && state.sevFilter !== v ? "off" : ""}" style="flex:${n};background:${SEV[v]}" title="${n} ${v}: click to ${state.sevFilter === v ? "show all" : "show only these"}" aria-pressed="${state.sevFilter === v}"></button>`).join("") || '<i></i>'}</div>
        <div class="sevKey">${sevN.map(([v, n]) => `<button data-sev="${state.sevFilter === v ? "" : v}" class="${state.sevFilter === v ? "on" : state.sevFilter ? "off" : ""}" ${n ? "" : "disabled"}><i style="background:${SEV[v]}"></i>${v[0].toUpperCase() + v.slice(1)} <b>${n}</b></button>`).join("")}
          ${guesses ? `<button data-guesses title="findings matched only by a name: often not real">${state.showGuesses ? "Hide" : "Show"} ${guesses} guesses</button>` : ""}</div></div>`;
      const byFeature = state.issueGroup === "feature";
      const rowOf = (f) => `<div class="row k ${state.fid === f.id ? "sel" : ""}" data-id="${esc(f.cause || f.node)}" data-fid="${esc(f.id)}" data-dtab="issues" title="${esc(f.title.replace(/`/g, ""))}"><span class="dot" style="color:${SEV[f.severity]}"></span><span class="nm">${esc(f.title.replace(/`/g, ""))}<span class="sub">${byFeature ? CAT[f.category].icon + " " + esc(CAT[f.category].label) + " · " : ""}${esc(f.file?.split("/").slice(-2).join("/")||byId.get(f.node)?.name||"")}${f.line?":"+esc(f.line):""}</span></span>
              <span class="aside">${f.scope === "dev" ? '<span class="tag">dev</span>' : ""}<span class="chipx" style="background:${SEV[f.severity]}">${f.severity}</span></span></div>`;
      html = `<div class="seg issueGroup"><button data-igroup="rule" class="${byFeature ? "" : "on"}">By rule</button><button data-igroup="feature" class="${byFeature ? "on" : ""}">By feature</button></div>
        <div class="filters">${[["", "All", base.filter(bySev).length], ...cats.map((c) => [c, CAT[c].label, base.filter((f) => f.category === c && bySev(f)).length])]
          .map(([c, l, n]) => `<button class="btn ${(state.catFilter || "") === c ? "on" : ""}" data-filter="${c}">${l} ${n}</button>`).join("")}</div>${sevChart}`;
      if (byFeature) {
        const groups = new Map();
        for (const f of shown) for (const name of featuresOfIssue(f)) (groups.get(name) || groups.set(name, []).get(name)).push(f);
        const rank = (fs) => fs.reduce((t, f) => t + ({ high: 9, medium: 3, low: 1 })[f.severity], 0);
        html += [...groups].sort((a, b) => (a[0] === NO_FEATURE) - (b[0] === NO_FEATURE) || rank(b[1]) - rank(a[1])).map(([name, fs]) =>
          `<div class="grp">${esc(name)} · ${fs.length}<span class="grpSev">${["high", "medium", "low"].map((v) => { const n = fs.filter((f) => f.severity === v).length; return n ? `<i style="background:${SEV[v]}">${n}</i>` : ""; }).join("")}</span></div>` + fs.map(rowOf).join("")).join("")
          || `<div class="note" style="color:${STATE.ok}">✓ nothing found</div>`;
      } else html += cats.filter((c) => !state.catFilter || c === state.catFilter).map((c) => {
          const fs = shown.filter((f) => f.category === c);
          if (!fs.length) return `<div class="grp">${CAT[c].icon} ${CAT[c].label}</div><div class="note" style="color:${STATE.ok}">${state.sevFilter ? "none at this severity" : "✓ nothing found"}</div>`;
          return `<div class="grp">${CAT[c].icon} ${CAT[c].label} · ${fs.length}</div>` + fs.map(rowOf).join("");
        }).join("");
    } else if (state.tab === "compare") {
      const C = G.compare, envs = C.envs;
      const live = findings.filter((f) => f.scope !== "dev" && f.confidence !== "name-only").sort((a, b) => ({ high: 0, medium: 1, low: 2 })[a.severity] - ({ high: 0, medium: 1, low: 2 })[b.severity]);
      const mark = (e, f) => e.fixed.includes(f.id)
        ? `<span class="cmp ok" title="${e.gone.includes(f.id) ? "the code that had it is gone in " + esc(e.name) : e.touched.includes(f.id) ? "fixed: the code changed in " + esc(e.name) : "no longer found in " + esc(e.name)}">${e.gone.includes(f.id) ? "gone" : "fixed"}</span>`
        : `<span class="cmp bad" title="still in ${esc(e.name)}">open</span>`;
      const pick = state.cmpEnv && envs.find((e) => e.name === state.cmpEnv) || envs[0];
      html = `<div class="note">This map is <b>${esc(C.reference)}</b>${C.referenceHead ? " @" + esc(C.referenceHead) : ""}. For each of its problems: is it fixed in the other ${envs.length > 1 ? "environments" : "environment"}? Problems found only there are listed as new.</div>
        <div class="bento">${envs.map((e) => card(`${esc(C.reference)} → ${esc(e.name)}`, e.fixed.length, `fixed · ${e.open.length} still open · ${e.new.length} new`, "compare", { color: e.fixed.length ? STATE.ok : STATE.medium })).join("")}</div>
        <div class="grp">Problems in ${esc(C.reference)} · ${live.length}<span class="cmp-h">${envs.map((e) => `<b>${esc(e.name)}</b>`).join("")}</span></div>`
        + live.map((f) => `<div class="row k ${state.fid === f.id ? "sel" : ""}" data-id="${esc(f.cause || f.node)}" data-fid="${esc(f.id)}" data-dtab="issues" title="${esc(f.title.replace(/`/g, ""))}"><span class="dot" style="color:${SEV[f.severity]}"></span><span class="nm">${esc(f.title.replace(/`/g, ""))}</span><span class="aside">${envs.map((e) => mark(e, f)).join("")}</span></div>`).join("")
        + (envs.length > 1 ? `<div class="filters" style="margin-top:14px">${envs.map((e) => `<button class="btn ${e === pick ? "on" : ""}" data-cmpenv="${esc(e.name)}">New in ${esc(e.name)} ${e.new.length}</button>`).join("")}</div>` : "")
        + `<div class="grp">New in ${esc(pick.name)} · not in ${esc(C.reference)} · ${pick.new.length}</div>`
        + (pick.new.length ? pick.new.map((f) => `<div class="row k" ${byId.get(f.node) ? `data-id="${esc(f.node)}"` : ""} title="${esc((f.plain || "") + " " + (f.tech || ""))}"><span class="dot" style="color:${SEV[f.severity]}"></span><span class="nm">${esc(f.title.replace(/`/g, ""))}<small style="display:block;color:var(--dim)">${esc(f.file || "")}${f.line ? ":" + f.line : ""}</small></span><span class="aside"><span class="chipx" style="background:${SEV[f.severity]}">${f.severity}</span></span></div>`).join("") : `<div class="note" style="color:${STATE.ok}">✓ nothing new</div>`)
        + (pick.endpointsAdded.length || pick.endpointsRemoved.length ? `<div class="grp">Endpoints in ${esc(pick.name)} · +${pick.endpointsAdded.length} −${pick.endpointsRemoved.length}</div>`
          + pick.endpointsAdded.slice(0, 30).map((n) => `<div class="row k"><span class="dot" style="color:${STATE.ok}">+</span><span class="nm">${esc(n)}</span></div>`).join("")
          + pick.endpointsRemoved.slice(0, 30).map((n) => `<div class="row k"><span class="dot" style="color:${SEV.high}">−</span><span class="nm">${esc(n)}</span></div>`).join("") : "");
    } else if (state.tab === "evidence") {
      html = monitor();
    } else if (state.tab === "people") {
      // who knows which code: ownership, areas, what each person touched lately, and where the team depends on one person
      const area = (n) => { const parts = (n.file || "").split("/"); return parts.length > 2 ? parts.slice(0, 2).join("/") : parts.length > 1 ? parts[0] : "(root)"; };
      const owned = nodes.filter((n) => n.owners?.length && n.file);
      const latest = owned.reduce((m, n) => (n.lastChange > m ? n.lastChange : m), "");
      const daysAgo = (d) => d && latest ? Math.round((Date.parse(latest) - Date.parse(d)) / 864e5) : null;
      const stats = authors.map((a) => {
        const own = owned.filter((n) => n.owners[0].name === a);
        const touched = owned.filter((n) => n.owners.some((o) => o.name === a));
        const last = touched.reduce((m, n) => { const d = n.owners.find((o) => o.name === a)?.last; return d && d > m ? d : m; }, "");
        const areas = Object.create(null);
        for (const n of own) areas[area(n)] = (areas[area(n)] || 0) + 1;
        return { a, own, touched, last, solo: own.filter((n) => n.owners.length === 1), areas: Object.entries(areas).sort((x, y) => y[1] - x[1]) };
      }).sort((x, y) => y.own.length - x.own.length);
      // team view: areas that only one person knows
      const byArea = Object.create(null);
      for (const n of owned) { const a = (byArea[area(n)] ||= { units: 0, people: new Map() }); a.units++; for (const o of n.owners) a.people.set(o.name, (a.people.get(o.name) || 0) + o.commits); }
      const risky = Object.entries(byArea).filter(([, v]) => v.units >= 3 && v.people.size === 1).sort((x, y) => y[1].units - x[1].units);
      const me = state.author && stats.find((x) => x.a === state.author);
      const card2 = (label, v, sub, color) => `<button type="button" data-person-filter="${label}" aria-pressed="${state.personFilter === label}" class="card"><span class="cl">${label}</span><span>${pixels(v, color || "var(--accent)")}<span class="cs">${sub}</span></span></button>`;
      const detail = (x) => {
        const eps = x.own.filter((n) => n.k === "endpoint" || n.k === "handler");
        const untested = x.own.filter((n) => n.k === "endpoint" && !n.tests);
        const ids = new Set(x.own.map(n => n.id));
        const problems = liveFindings.filter(f => ids.has(f.cause || f.node) && f.confidence !== "name-only");
        const c = {high:0, medium:0, low:0};
        for (const f of problems) c[f.severity]++;
        const key = state.personFilter;
        let results = "";
        if (key) {
          const issues = key === "Issues in their code";
          const term = x.a.toLowerCase().includes(state.q) ? "" : state.q;
          const hit = n => !term || matches(n);
          const filtered = problems.filter(f => (!state.personSeverity || f.severity === state.personSeverity) &&
              (!term || [f.title, f.file, f.rule, f.category].join(" ").toLowerCase().includes(term)));
          const units = issues ? filtered.map(f => byId.get(f.cause || f.node)).filter(Boolean)
            : (key === "Touched" ? x.touched : key === "Untested API" ? untested : key === "Owns" ? x.own : x.own.filter(n => area(n) === key.slice(5))).filter(hit);
          queueMicrotask(() => setListFocus(units));
          results = `<div class="grp">${esc(key.replace(/^area:/,""))} · ${units.length} <button class="btn" data-person-filter="">Clear</button></div>`;
          if (issues) {
            results += '<div class="seg">' + ["","high","medium","low"].map(k => `<button data-person-sev="${k}" class="${(state.personSeverity || "") === k ? "on" : ""}">${k || "All"}</button>`).join("") + '</div>';
            results += filtered.map(f => `<button class="person-issue" data-fid="${esc(f.id)}"><b style="color:${SEV[f.severity]}">${esc(f.severity)}</b> · ${esc(f.category)}<br>${esc(f.title)}<small>${esc(f.file)} · ${f.line || ""}</small></button>`).join("");
          } else results += units.map(n => row(n, "", key === "Untested API" ? 'data-dtab="tests"' : "", n.file)).join("");
          if (!units.length) results += '<p class="note">No matches for these filters.</p>';
        }
        const recent = [...x.touched].map((n) => ({ n, d: n.owners.find((o) => o.name === x.a)?.last })).filter((r) => r.d).sort((p, q) => (q.d > p.d ? 1 : -1)).slice(0, 12);
        return `<div class="person">
          <div class="bento">${card2("Owns", x.own.length, `${x.solo.length} only they have changed`)}${card2("Touched", x.touched.length, x.last ? `last change ${x.last}` : "")}
            ${card2("Issues in their code", problems.length, `${c.high} high · ${c.medium} medium · ${c.low} low`, c.high ? SEV.high : c.medium ? SEV.medium : STATE.ok)}${card2("Untested API", untested.length, `of ${x.own.filter((n) => n.k === "endpoint").length} endpoints they own`, untested.length ? STATE.medium : STATE.ok)}</div>
          ${results}
          <div class="grp">Areas they own most</div>
          ${x.areas.slice(0, 8).map(([ar, k]) => { const tot = byArea[ar]?.units || k; return `<div class="row k" data-area="${esc(ar)}"><span class="nm">${esc(ar)}</span><span class="aside"><span class="bar"><i style="width:${Math.round(100 * k / tot)}%;background:${authorColor(x.a)}"></i></span>${k}/${tot}</span></div>`; }).join("")}
          <div class="grp">Recently touched</div>
          ${recent.map((r) => `<div class="row k" data-id="${esc(r.n.id)}"><span class="nm">${esc(r.n.name)}</span><span class="aside">${r.d}${daysAgo(r.d) !== null ? ` · ${daysAgo(r.d)}d` : ""}</span></div>`).join("") || `<div class="note">No dated changes.</div>`}
          ${eps.length ? `<div class="grp">API they own · ${eps.length}</div>` + eps.slice(0, 15).map((n) => row(n, n.tests ? "" : `<span style="color:${STATE.medium}">untested</span>`)).join("") : ""}
          ${x.solo.length ? `<div class="grp">Only ${esc(x.a)} has changed these · ${x.solo.length}</div><div class="note">If ${esc(x.a)} is away, nobody else has worked on this code. Pair on it or review it together.</div>` + x.solo.slice(0, 10).map((n) => row(n)).join("") : ""}
        </div>`;
      };
      html = `<div class="note">Who knows which code, from git history (names only). Click a person for their areas, recent work, API and issues; the map lights up their code.</div>`
        + stats.filter(x => !state.q || x === me || x.a.toLowerCase().includes(state.q)).map((x) => `<div class="row k ${state.author === x.a ? "sel" : ""}" data-author="${esc(x.a)}"><span class="dot" style="color:${authorColor(x.a)}"></span><span class="nm">${esc(x.a)}<small style="display:block;color:var(--dim)">${x.areas.slice(0, 2).map(([ar]) => esc(ar)).join(" · ")}${x.last ? ` · active ${x.last}` : ""}</small></span><span class="aside">${x.own.length} owned · ${x.solo.length} solo</span></div>${me === x ? detail(x) : ""}`).join("")
        + (risky.length ? `<div class="grp">Areas only one person knows · ${risky.length}</div><div class="note">Everything in these folders was changed by one person. A good place to pair or spread reviews.</div>`
          + risky.slice(0, 12).map(([ar, v]) => { const who = [...v.people.keys()][0]; return `<div class="row k" data-author="${esc(who)}"><span class="dot" style="color:${authorColor(who)}"></span><span class="nm">${esc(ar)}</span><span class="aside">${v.units} units · ${esc(who)}</span></div>`; }).join("") : "")
        + (authors.length <= 1 ? `<div class="callout">Only one author in the history, so every part has a single owner. This view comes alive with a team.</div>` : "");
    } else if (state.tab === "impact") {
      html=reviewPanel();
    }
    if (state.tab === "brief" && G.mapping?.total) {
      const m=G.mapping;
      html += `<div class="grp">Caller coverage · static</div><div class="note">${m.linked} of ${m.total} APIs with an inferred client · ${m.inferred.length} generic dispatchers. Runtime calls are counted separately in Activity.</div>`;
      for (const [title,ids] of [["Ambiguous",m.ambiguous],["Missing",m.missing]]) {
        if (ids.length) html += `<details><summary>${title} · ${ids.length}</summary>` + ids.filter(id=>byId.has(id)).map(id=>row(byId.get(id))).join("") + "</details>";
      }
    }
    $("#list").innerHTML = html || `<div class="note">Nothing here.</div>`;
  }
  $("#list").onclick = (e) => {
    { const im=e.target.closest(".imCard>summary"); if(im){const k=im.parentElement.dataset.im;(state.openImpact||={})[k]=!im.parentElement.open} }
    const filter=e.target.closest("[data-review-filter]");
    if(filter){state.reviewFilter=state.reviewFilter===filter.dataset.reviewFilter?null:filter.dataset.reviewFilter;renderList();return}
    const ex = e.target.closest("[data-explore]");
    if (ex) { state.explore = ex.dataset.explore; renderList(); return; }
    const tfl = e.target.closest("[data-tfilter]");
    if (tfl) { state.testFilter = tfl.dataset.tfilter; renderList(); $("#list").scrollTop = 0; return; }
    if (e.target.closest("[data-pronly]")) {
      if(state.sel)select(null);
      state.scope=null;
      if(state.view==="system")applyView("map");
      state.hiddenFloors.delete(5);
      state.prOnly = !state.prOnly;
      window.keelAtlas?.syncPR();
      setListFocus(state.prOnly ? [...G.diff.changed, ...G.diff.impacted].map((x) => byId.get(x)).filter(Boolean) : null, true);
      state.colorMode = "change"; syncControls(); refresh(); renderList();
      requestAnimationFrame(fit);
      return;
    }
    const ce = e.target.closest("[data-cmpenv]");
    if (ce) { state.cmpEnv = ce.dataset.cmpenv; renderList(); return; }
    const ig = e.target.closest("[data-igroup]");
    if (ig) { state.issueGroup = ig.dataset.igroup; localStorage.setItem("keel.issueGroup", state.issueGroup); renderList(); return; }
    const sv = e.target.closest("[data-sev]");
    if (sv) { state.sevFilter = sv.dataset.sev || null; renderList(); return; }
    if (e.target.closest("[data-guesses]")) { state.showGuesses = !state.showGuesses; renderList(); return; }
    const flt = e.target.closest("[data-filter]");
    if (flt) { state.catFilter = flt.dataset.filter || null; renderList(); return; }
    const go = e.target.closest("[data-goto]");
    if (go) return goTab(go.dataset.goto, go.dataset.cat || null);
    const card = e.target.closest("[data-person-filter],[data-area],[data-person-sev]");
    if (card) {
      const d = card.dataset;
      if (d.personSev !== undefined) state.personSeverity = d.personSev;
      else {
        const key = d.area ? "area:" + d.area : d.personFilter;
        state.personFilter = state.personFilter === key ? "" : key;
        state.personSeverity = "";
      }
      if (!state.personFilter) setListFocus(null);
      renderList();
      $(".person")?.scrollIntoView({block:"start"});
      return;
    }
    const a = e.target.closest("[data-author]");
    if (a) {
      state.author = state.author === a.dataset.author ? null : a.dataset.author;
      state.personFilter = state.personSeverity = "";
      setListFocus(null);
      state.colorMode = state.author ? "owner" : "floor";
      syncControls(); refresh(); renderList(); return;
    }
    const fi = e.target.closest("[data-fid]");
    if (fi) { const f = findings.find((x) => x.id === fi.dataset.fid); if (f) { showIssue(f); return; } }
    const it = e.target.closest("[data-id]");
    if (it) select(it.dataset.id, { fly: true, dtab: it.dataset.dtab || "overview" });
  };

  // one issue's own path: the endpoints (and screens) that reach the problem, the calls in between,
  // and what the problem unit touches. Everything else is hidden and the camera frames just this.
  function issuePath(f) {
    const target = f.cause || f.node;
    const ends = new Set((f.endpoints || [f.node]).filter((x) => byId.get(x)?.k === "endpoint"));
    const keep = new Set([target]), parent = new Map([[target, null]]), q = [target];
    let found = 0;
    while (q.length && found < 6) {  // walk up the callers to the endpoints, shortest paths first
      const x = q.shift();
      if (byId.get(x)?.k === "endpoint" && x !== target && (!ends.size || ends.has(x))) {
        found++;
        for (let y = x; y; y = parent.get(y)) keep.add(y);
        for (const l of inc.get(x)) if (l.kind === "http") { const c = idOf(l.source); keep.add(c); for (const l2 of inc.get(c)) if (byId.get(idOf(l2.source))?.k === "page") keep.add(idOf(l2.source)); }
        continue;
      }
      for (const l of inc.get(x) || []) {
        if (l.kind === "tests") continue;
        const y = idOf(l.source);
        if (!parent.has(y)) { parent.set(y, x); q.push(y); }
      }
    }
    for (const e of ends) {
      keep.add(e);
      for (const l of inc.get(e) || []) if (l.kind === "http") { const c = idOf(l.source); keep.add(c); for (const l2 of inc.get(c)) if (byId.get(idOf(l2.source))?.k === "page") keep.add(idOf(l2.source)); }
    }
    if (!found && !ends.size) {  // no endpoint above it: show what calls it and what it calls, not one lone box
      let n = 0;
      for (const l of inc.get(target) || []) if (l.kind !== "tests" && n++ < 6) keep.add(idOf(l.source));
      n = 0;
      for (const l of out.get(target) || []) if (l.kind === "calls" && n++ < 6) keep.add(idOf(l.target));
    }
    for (const l of out.get(target) || []) { const t = byId.get(idOf(l.target)); if (t && ["table", "external", "job"].includes(t.k)) keep.add(t.id); }
    if (byId.get(target)?.k === "endpoint") for (const l of out.get(target)) if (l.kind === "handles") keep.add(idOf(l.target));
    const fl = new Set(links.filter((l) => keep.has(idOf(l.source)) && keep.has(idOf(l.target)) && l.kind !== "tests"));
    return { all: keep, up: keep, down: keep, links: fl, issue: f.id };
  }
  function showIssue(f) {
    const id = f.cause || f.node;
    state.fid = f.id;
    if (state.view === "map") {  // the Map shows the problem unit's own flow
      select(id, { dtab: "issues", reveal: false });  // open the flow from where you are: Esc comes back here
      window.keelAtlas?.showFlow(id);
      state.fid = f.id; renderDetail(); renderList();
      return;
    }
    if (state.view === "system") applyView("3d");
    select(id, { dtab: "issues" });
    state.fid = f.id;
    state.flow = issuePath(f);
    state.isolate = true;
    state.scope = null;  // the issue path may lie outside the part the Map was inside
    refresh(); renderDetail(); renderList();
    setTimeout(() => frameIds(state.flow?.all || new Set([id])), 60);
  }
  $("#q").oninput = (e) => { state.q = e.target.value.trim().toLowerCase(); renderList(); };

  // ================================================================ right drawer: drill into one unit
  const repo = G.meta.repo;
  const vsc = (n, line) => (repo ? `vscode://file/${encodeURI(repo + "/" + n.file)}:${line || n.line || 1}` : null);
  function highlight(code, lang) {
    const kw = lang === "py" ? /\b(def|class|return|if|elif|else|for|while|in|not|and|or|is|None|True|False|import|from|as|with|try|except|raise|async|await|yield|lambda|pass)\b/g
      : /\b(const|let|var|function|return|if|else|for|while|of|in|new|await|async|import|from|export|default|type|interface|null|undefined|true|false|try|catch|throw)\b/g;
    const keep = [];
    const hold = (cls) => (m) => { keep.push(`<span class="${cls}">${m}</span>`); return `\u0000${keep.length - 1}\u0000`; };
    let s = esc(code).replace(/(&quot;.*?&quot;|'[^'\n]*'|`[^`\n]*`)/g, hold("str")).replace(lang === "py" ? /#.*$/gm : /\/\/.*$/gm, hold("com"));
    s = s.replace(kw, '<span class="kw">$1</span>').replace(/\b(\d+)\b/g, '<span class="num">$1</span>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  }
  const claudePrompt = (f) => {
    const n = byId.get(f.node);
    return `In this repo, ${f.file}:${f.line} (\`${n?.name}\`) has a ${f.category} issue flagged by keel: ${f.title.replace(/`/g, "")}.\n\nDetail: ${f.tech}\nSuggested fix: ${f.fix}\n\nPlease fix it with the smallest safe change, keep behaviour the same, and add or update a test that proves it.`;
  };
  const testPrompt = (n) => {
    const r = untestedRisk.get(n.id);
    const h = outOf(n.id, "handles")[0];
    return `Write a test for \`${n.name}\` (handler \`${h?.name}\` in ${h?.file}). Nothing tests it today.` +
      (r?.writes.length ? ` It writes ${r.writes.join(", ")}: assert those rows change correctly.` : "") +
      (r?.external.length ? ` It calls ${r.external.join(", ")}: fake those in the test.` : "") +
      " Cover the happy path and one permission failure (a user who should not be allowed). Follow the patterns in the existing test suite.";
  };

  // what a good set of tests for this flow checks, and whether the flow gives a reason to doubt it is checked
  function testIdeas(n) {
    const f = state.flow || flowOf(n.id);
    const down = [...f.down].map((x) => byId.get(x)).filter(Boolean);
    const writes = [...new Set([...f.links].filter((l) => l.kind === "writes").map((l) => byId.get(idOf(l.target))?.name))].filter(Boolean);
    const ext = down.filter((x) => x.k === "external").map((x) => x.name);
    const jobs = down.filter((x) => x.k === "job").map((x) => x.name.replace("job: ", ""));
    const guarded = down.some((x) => /auth|current_user|identity|require|permission|ctx/i.test(x.name));
    const untested = down.filter((x) => x.tests === 0 && ["handler", "function", "service"].includes(x.k) && x.id !== n.id);
    const issues = down.flatMap((x) => (findingsOf.get(x.id) || []).filter((i) => i.severity !== "low"));
    const count = n.tests || 0;
    return [
      { ok: count > 0, text: count ? `The normal case works (${plural(count, "test")})` : "The normal case: call it the way a screen does and check the answer" },
      guarded && { ok: count >= 2, text: "Someone without access is turned away (wrong user, signed out)" },
      writes.length && { ok: count >= 2, text: `The saved data is right afterwards: ${writes.slice(0, 3).map((w) => "`" + w + "`").join(", ")}` },
      ext.length && { ok: false, text: `${ext.join(", ")} is slow or down: the person gets a clear error, nothing half-saved` },
      jobs.length && { ok: false, text: `The background job ${jobs.map((j) => "`" + j + "`").join(", ")} is queued with the right data` },
      { ok: count >= 3, text: "Bad input is rejected with a clear message (missing field, wrong type)" },
      untested.length && { ok: false, text: `Code in this flow no test reaches: ${untested.slice(0, 3).map((x) => "`" + x.name.split(".").pop() + "`").join(", ")}${untested.length > 3 ? ` and ${untested.length - 3} more` : ""}` },
      issues.length && { ok: false, text: `A test that proves the fix for: ${issues[0].title.replace(/`/g, "")}` },
    ].filter(Boolean);
  }
  const ideasPrompt = (n, ideas) => `Strengthen the tests for \`${n.name}\`${n.file ? ` (${n.file})` : ""}. ${n.tests ? `It has ${plural(n.tests, "test")} today.` : "Nothing tests it today."} Add tests for:\n`
    + ideas.filter((i) => !i.ok).map((i) => "- " + i.text.replace(/`/g, "")).join("\n") + "\nFollow the patterns in the existing test suite. Fake outside services.";
  // big maps: source code lives in code/c<N>.js files; a script tag works when the page is opened from disk too
  const codeLoads = new Map();
  window.keelCode = (chunk) => { for (const [id, code] of Object.entries(chunk)) { const x = byId.get(id); if (x) x.code = code; } };
  function loadCode(c) {
    if (!codeLoads.has(c)) codeLoads.set(c, new Promise((res) => {
      const s = document.createElement("script");
      s.src = `code/c${c}.js`; s.onload = res; s.onerror = () => { for(const n of nodes) if(n.cc===c)delete n.cc; codeLoads.delete(c); res(); };
      document.head.appendChild(s);
    }));
    return codeLoads.get(c);
  }
  function briefPoints(points) {
    if (!points.length) return "";
    const rows = points.map((x) => { const m = /^\*\*([^*]{1,40}?):?\*\*:?\s*(.*)$/s.exec(x); return m ? [m[1].replace(/:$/, ""), m[2]] : null; });
    if (rows.some((r) => !r)) return `<ul>${points.map((x) => `<li>${mdb(x)}</li>`).join("")}</ul>`;
    return `<div class="bpts">${rows.map(([k, v]) => `<div class="bpt"><b>${esc(k)}</b><span>${mdb(v)}</span></div>`).join("")}</div>`;
  }
  function renderDetail() {
    const n = state.sel && byId.get(state.sel);
    const box = $("#right");
    box.classList.toggle("open", !!n);
    if (!n) return;
    const issues = [...(findingsOf.get(n.id) || [])].sort((a,b)=>Number(b.id===state.fid)-Number(a.id===state.fid));
    const FOLDED = { issues: "risk", code: "code", links: "links" };  // these used to be tabs: now Overview sections
    if (FOLDED[state.dtab]) { state.focusSec = FOLDED[state.dtab]; state.dtab = "overview"; }
    const tabs = [["overview", "Overview"], ...(n.k === "endpoint" ? [["load", "Load"]] : []), ["tests", `Tests${n.tests === 0 ? " ·  none" : n.tests ? " " + n.tests : ""}`]];
    if (!tabs.some(([k]) => k === state.dtab)) state.dtab = "overview";
    const crumbs = state.trail.map((id) => byId.get(id)).filter(Boolean);
    const href = n.file && vsc(n);
    box.innerHTML = `
      <button class="x" data-act="close" title="close (esc)">×</button>
      <div class="dhead">
        <div class="crumbs">${crumbs.length ? `<button class="back" data-act="back">← back</button>` + crumbs.slice(-3).map((c) => `<span>/</span><button data-id="${esc(c.id)}">${esc(shortName(c))}</button>`).join("") : "&nbsp;"}</div>
        <div class="kindline"><span style="color:${floorColor(n.layer)}">${n.layer + 1} ${esc(LAYERS[n.layer]?.name ?? "")} · ${esc(KINDS[n.k]?.label)}</span>
          ${changeTag(n)}
          ${n.tests !== undefined && n.k !== "test" ? `<span class="tag ${n.tests ? "ok" : "bad"}">${n.tests ? plural(n.tests, "test") : "untested"}</span>` : ""}
          ${issues.length ? `<span class="chipx" style="background:${SEV[n.worst]}">${plural(issues.length, "issue")}</span>` : ""}</div>
        <h2>${esc(n.name).replaceAll("/","<wbr>/")}</h2>
        ${n.file ? (href ? `<a href="${href}" title="open in VS Code">${esc(n.file)}${n.line ? ":" + n.line : ""} ↗</a>` : `<a>${esc(n.file)}${n.line ? ":" + n.line : ""}</a>`) : ""}
        <div class="actions">
          <button class="btn ${state.isolate ? "on" : ""}" data-act="isolate" title="hide everything that is not part of this flow">Isolate</button>
          <button class="btn" data-act="frame" title="center the camera on it">Focus</button>
        </div>
      </div>
      <div class="dtabs">${tabs.map(([k, l]) => `<button data-dtab="${k}" class="${state.dtab === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="dbody">${detailBody(n, issues)}</div>${""}
      <div class="dfoot">${mainAction(n, issues)}<button class="btn" data-act="tour" title="read the flow one step at a time">Walk through</button>
        <button class="btn" data-act="fly" title="move the 3D camera along this request, one step at a time">Fly along</button></div>`;
    focusSection();
  }
  function focusSection() {
    const key = state.focusSec; if (!key) return;
    state.focusSec = null;
    const sec = $(`#right [data-sec="${key}"]`); if (!sec) return;
    sec.open = true;
    const target = (key === "risk" && state.fid && sec.querySelector(`[data-issue="${CSS.escape(state.fid)}"]`)) || sec;
    if (target.tagName === "DETAILS") target.open = true;
    requestAnimationFrame(() => target.scrollIntoView({ block: "start", behavior: document.body.classList.contains("motion") ? "auto" : "smooth" }));
  }
  // The one thing to do next, pinned under the panel: fix the worst issue, else add the missing test, else read the flow.
  function mainAction(n, issues) {
    const worst = issues.slice().sort((a, b) => (SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0))[0];
    if (worst) return `<button class="btn primary" data-copy="${(findingsOf.get(n.id) || []).indexOf(worst)}" title="copy a prompt for Codex or Claude Code that fixes: ${esc(worst.title)}">Copy fix prompt</button>`;
    if (n.tests === 0) return `<button class="btn primary" data-copy-ideas="1" title="copy a prompt that writes the missing tests">Copy test prompt</button>`;
    return "";
  }
  const SEV_RANK = { high: 3, medium: 2, low: 1 };
  // Overview sections remember whether the reader left them open or closed.
  const openSections = JSON.parse(localStorage.getItem("keel.sections") || "{}");
  const section = (key, title, badge, body, open) => `<details class="dsec" data-sec="${key}" ${(openSections[key] ?? open) ? "open" : ""}>
    <summary><span>${title}</span>${badge || ""}</summary><div class="dsec-b">${body}</div></details>`;
  $("#right").addEventListener("toggle", (e) => {
    const sec = e.target.closest?.("[data-sec]");
    if (!sec) return;
    openSections[sec.dataset.sec] = sec.open;
    localStorage.setItem("keel.sections", JSON.stringify(openSections));
    if (sec.dataset.sec === "code" && sec.open && !sec.querySelector(".code")) renderDetail();
  }, true);

  // The features an issue reaches: the API areas of the requests whose path runs through it.
  const NO_FEATURE = "Not on a request path";
  const featureCache = new Map();
  function featuresOfIssue(issue) {
    if (featureCache.has(issue.id)) return featureCache.get(issue.id);
    const area = (n) => (n.group || "").split(".").pop() || (n.path || "").split("/").filter((x) => x && x !== "api" && !x.startsWith("{") && !x.startsWith(":"))[0] || n.name;
    const eps = [...new Set([...(issue.endpoints || []), ...issuePath(issue).all])].map((id) => byId.get(id)).filter((n) => n && n.k === "endpoint");
    const names = [...new Set(eps.map(area))].slice(0, 3);
    const out = names.length ? names : [NO_FEATURE];
    featureCache.set(issue.id, out);
    return out;
  }
  function affectedFeatures(issue) {
    const affected = [...new Set([...(issue.endpoints||[]), ...issuePath(issue).all])]
      .map(id=>byId.get(id)).filter(n=>n&&["page","endpoint"].includes(n.k));
    return '<h3>Affected screens and APIs · inferred</h3><div class="affected">'+
      (affected.length ? affected.map(n=>'<button data-id="'+esc(n.id)+'">'+esc(n.name)+'</button>').join("") :
        "No screen or endpoint linked to this finding.")+'</div>';
  }
  function issueCard(n, x) {
    return `
        <div class="issue">
          <div class="kindline" style="margin:0 0 6px"><span class="chipx" style="background:${SEV[x.severity]}">${x.severity}</span><span>${CAT[x.category].icon} ${CAT[x.category].label}</span>${x.scope === "dev" ? '<span class="tag">dev only</span>' : ""}</div>
          <h3>Impact</h3><div class="plain">${md(x.plain)}</div>
          ${affectedFeatures(x)}
          <h3>Suggested fix</h3><div class="plain repair">${md(x.fix)}</div>
          <details class="proof"><summary>Technical detail & source</summary><div class="doc" style="border-color:var(--cyan)">${md(x.tech)}${x.line && n.file && vsc(n, x.line) ? ` <a href="${vsc(n, x.line)}">line ${x.line} ↗</a>` : ""}</div>
          ${n.code ? codeBlock(n) : '<button class="btn" data-sec-go="code">Open source</button>'}</details>
          <p>Owner · ${esc(x.owner || "Unassigned")} (${esc(x.ownerSource || "no history")})</p>
          <div class="actions"><button class="btn" data-handoff="${esc(x.id)}">Share handoff</button>
          <button class="btn" data-assign="${esc(x.id)}">Copy assignment</button></div>
          <div class="actions"><button class="btn" data-copy="${(findingsOf.get(n.id)||[]).indexOf(x)}">Copy fix prompt</button><button class="btn" data-ignore="${esc(x.id)}" title="copy the keel.json entry that hides this">Copy ignore rule</button></div>
        </div>`;
  }
  function linksBody(n) {
    const ins = inc.get(n.id), outs = [...out.get(n.id)].sort((a, b) => (a.line || 0) - (b.line || 0));
    return `<h3>Uses · ${outs.length}</h3>${outs.map((l) => linkRow(l, byId.get(idOf(l.target)))).join("") || '<div class="note" style="padding:0">nothing</div>'}
      <h3>Used by · ${ins.length}</h3>${ins.map((l) => linkRow(l, byId.get(idOf(l.source)))).join("") || '<div class="note" style="padding:0">nothing</div>'}`;
  }
  function detailBody(n, issues) {
    const f = state.flow;
    if (state.dtab === "load") return loadBody(n);
    if (state.dtab === "overview") {
      const inFlow = (k, set) => [...set].map((x) => byId.get(x)).filter((x) => x && x.k === k && x.id !== n.id);
      const writes = new Set([...f.links].filter((l) => l.kind === "writes").map((l) => idOf(l.target)));
      const chips = (arr, max = 8) => arr.slice(0, max).map((x) => `<span class="c" data-id="${esc(x.id)}" style="color:${x.k === "table" && writes.has(x.id) ? STATE.medium : floorColor(x.layer)}" title="${esc(x.name)}">${esc(shortName(x))}${x.k === "table" && writes.has(x.id) ? " ✎" : ""}</span>`).join("") + (arr.length > max ? `<span class="tag">+${arr.length - max}</span>` : "");
      const lanes = [[0, inFlow("page", f.up)], [2, [...inFlow("endpoint", f.all), ...inFlow("missing_endpoint", f.all)]], [3, [...inFlow("handler", f.down), ...inFlow("service", f.down), ...inFlow("job", f.down)]],
        [4, [...inFlow("table", f.down), ...inFlow("external", f.down)]]].filter(([, a]) => a.length);
      const worst = issues.slice().sort((a, b) => (SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0))[0];
      const testLine = n.tests === undefined || n.k === "test" ? "" : n.tests
        ? `<div class="risk ok"><b>✓</b><span>${plural(n.tests, "test")} reach this.</span></div>`
        : `<div class="risk bad"><b>!</b><span>No test reaches this. A change here can break without anyone noticing.</span></div>`;
      const risk = issues.map((x, i) => `<details class="riskIssue" data-issue="${esc(x.id)}" ${x.id === state.fid || !state.fid && i === 0 && state.focusSec === "risk" ? "open" : ""}>
          <summary class="risk ${x.severity}"><b>${x.severity === "high" ? "!" : x.severity === "medium" ? "▲" : "·"}</b>
          <span>${md(x.title)}<small>${CAT[x.category].label} · ${x.severity} · details</small></span></summary>${issueCard(n, x)}</details>`).join("") + testLine
        + (n.change ? `<div class="risk warn"><b>Δ</b><span>Changed in this comparison (${esc(n.change)}).</span></div>` : "");
      const fix = worst ? `<div class="plain repair">${md(worst.fix)}</div><div class="note fixfor">For: ${md(worst.title)}${issues.length > 1 ? ` · <button class="linkish" data-sec-go="risk">${plural(issues.length - 1, "more issue")}</button>` : ""}</div>`
        : n.tests === 0 ? `<div class="plain">Add a test that goes through this. The Tests tab lists the cases worth checking.</div><button class="linkish" data-dtab-go="tests">See the cases →</button>`
        : `<div class="note" style="padding:0">Nothing to fix from the enabled checks.</div>`;
      const codeUnit = n.code || n.cc !== undefined ? n : n.k === "endpoint" ? outOf(n.id, "handles")[0] : null;
      const codeOpen = openSections.code ?? false;
      let code = `<div class="note" style="padding:0">No source for this unit.</div>`;
      if (codeUnit?.code) code = (codeUnit !== n ? `<div class="note" style="padding:0 0 8px">An endpoint's code is its handler, <code>${esc(codeUnit.name)}</code>:</div>` : "") + codeBlock(codeUnit);
      else if (codeUnit && codeUnit.cc !== undefined) { code = `<div class="loading-code" aria-label="Loading code"></div>`; if (codeOpen) loadCode(codeUnit.cc).then(renderDetail); }
      const facts = `<div class="facts">
          <div><b>${inc.get(n.id).filter((l) => l.kind !== "tests").length}</b><span>used by</span></div>
          <div><b>${out.get(n.id).length}</b><span>uses</span></div>
          <div><b style="color:${n.tests ? STATE.ok : n.tests === 0 ? STATE.high : "inherit"}">${n.tests ?? "–"}</b><span>tests</span></div>
          <div><b>${n.endLine && n.line ? n.endLine - n.line + 1 : "–"}</b><span>lines</span></div>
          <div><b>${n.churn ?? "–"}</b><span>commits</span></div>
          <div><b style="font-size:12px">${esc(n.owners?.[0]?.name ?? "–")}</b><span>knows it</span></div>
        </div>`;
      const badge = (text, kind) => `<em class="sbadge ${kind}">${text}</em>`;
      return section("what", "What it is", "", `<div class="plain">${mdb(explain(n))}</div>
          ${n.note ? `<div class="doc" style="border-color:var(--accent)"><b>Team note</b><br>${md(n.note)}</div>` : ""}
          ${n.doc ? `<div class="doc">${esc(n.doc)}</div>` : ""}${facts}`, true)
        + section("risk", "Risk", issues.length ? badge(plural(issues.length, "issue"), worst.severity) : n.tests === 0 ? badge("untested", "medium") : badge("low", "ok"), risk || `<div class="note" style="padding:0">No findings and no test gap.</div>`, true)
        + section("fix", "The fix", worst ? badge("1 step", "accent") : "", fix, !!worst || n.tests === 0)
        + section("flow", "How a request flows", badge(f.all.size + " units", ""), (lanes.map(([l, a]) => `<div class="lane"><span style="color:${floorColor(l)}">${l + 1} ${esc(LAYERS[l]?.name ?? "")}</span><div class="chips">${chips(a)}</div></div>`).join("") || `<div class="note" style="padding:0">Stands alone: nothing connects to it.</div>`) + `
        ${n.noCaller && G.callers?.reasons?.[n.noCaller] ? `<h3>Front-end caller</h3><div class="note">None. ${esc(G.callers.reasons[n.noCaller].label)}.</div>` : ""}
        ${n.servedBy?.length ? `<h3>Served by</h3><div class="note">${n.servedBy.map(esc).join(" · ")}<br><span class="dim">The same handler is mounted by each of these server files.</span></div>` : ""}
        ${n.sameAs && byId.has(n.sameAs) ? `<h3>Served by</h3><div class="note">Also mounted as <button class="linkish" data-id="${esc(n.sameAs)}">${esc(byId.get(n.sameAs).name)}</button>: front-end calls link there.</div>` : ""}
        ${n.access ? `<h3>Access · inferred</h3><div class="note">${esc(n.access)}${n.guards?.length ? "<br>"+esc(n.guards.join(" · ")) : ""}</div>` : ""}
        ${n.connections?.length ? `<h3>Database connections</h3><div class="note">${esc(n.connections.join(" · "))}</div>` : ""}
        ${n.server || (n.k === "page" && n.path) ? `<h3>Location</h3><div class="note">${esc(n.server || n.path)}</div>` : ""}
        ${n.info?.length ? `<div class="note">${esc(n.info.join(" · "))}</div>` : ""}`, true)
        + section("links", "Connections", badge(`${out.get(n.id).length} out · ${inc.get(n.id).length} in`, ""), linksBody(n), false)
        + section("code", "The code", codeUnit?.file ? badge(esc(codeUnit.file.split("/").pop()), "") : "", code, false);
    }
    if (state.dtab === "tests") {
      if (n.k === "test") {
        const hits = outOf(n.id, "tests");
        return `<div class="plain">${mdb(explain(n))}</div><h3>Exercises</h3>${hits.map((x) => linkRow({ kind: "tests" }, x)).join("") || '<div class="note" style="padding:0">nothing mapped</div>'}`
          + (n.helpers?.length ? `<h3>Uses helpers</h3><div class="chips">${n.helpers.map((h) => `<span class="tag">${esc(h)}</span>`).join("")}</div>` : "");
      }
      const by = (n.testedBy || []).map((x) => byId.get(x)).filter(Boolean);
      const target = n.k === "endpoint" || n.k === "missing_endpoint" ? n : null;
      const via = target ? [] : inFlowUp(n).filter((x) => x.k === "endpoint");
      const ideas = testIdeas(n);
      const todo = ideas.filter((i) => !i.ok).length;
      const head = !by.length
        ? `<div class="callout red" style="margin:0 0 12px"><b>No linked test found.</b> Keel could not trace a test to this unit. Check the cases below.`
          + (via.length ? ` The easiest way in is through ${list(via, 2)}.` : "") + `</div>`
        : `<div class="callout ${todo ? "" : "green"}" style="margin:0 0 12px"><b>${plural(n.tests, "test")} run through this.</b> `
          + (todo ? `${plural(todo, "case")} below ${todo === 1 ? "is" : "are"} probably not checked yet.` : "The usual cases look covered.")
          + (n.lineCoverage !== undefined ? ` Measured: ${Math.round(n.lineCoverage * 100)}% of its lines ran.` : "") + `</div>`;
      return head + `<h3>What good tests check here</h3>`
        + ideas.map((i) => `<div class="check ${i.ok ? "ok" : ""}"><span>${i.ok ? "✓" : "○"}</span><span>${md(i.text)}</span></div>`).join("")
        + (todo ? `<div class="actions"><button class="btn" data-copy-ideas="1">⧉ Copy test prompt for Codex or Claude Code</button></div>` : "")
        + (by.length ? `<h3>Tests that reach it · ${by.length}</h3>` + by.map((t) => `<div class="link" data-id="${esc(t.id)}"><span class="via" style="color:${floorColor(5)}">test</span><span class="nm">${esc(t.name)}</span><span class="ln">${esc(t.file.split("/").pop())}</span></div>`).join("") : "");
    }
    return linksBody(n);
  }
  function codeBlock(n) {
    const start = n.codeStart || n.line || 1;
    const callAt = new Map(out.get(n.id).filter((l) => l.line).map((l) => [l.line, l]));
    const miss = new Set(n.missingLines || []);
    return `<div class="code">${n.code.split("\n").map((ln, i) => {
      const no = start + i, l = callAt.get(no), t = l && byId.get(idOf(l.target));
      return `<div class="ln ${t ? "call" : ""} ${miss.has(no) ? "miss" : ""}" ${t ? `data-id="${esc(t.id)}"` : ""}><span>${no}</span><span>${highlight(ln, n.lang)}${t ? `<span class="to">→ ${esc(shortName(t))}</span>` : ""}</span></div>`;
    }).join("")}</div>`;
  }
  const linkRow = (l, x) => (x ? `<div class="link" data-id="${esc(x.id)}"><span class="via" style="color:${EDGE[l.kind]}">${esc(VIA[l.kind] ?? l.kind)}</span><span class="nm" style="color:${floorColor(x.layer)}">${esc(shortName(x))}</span><span class="ln">${l.line ? "L" + l.line : ""}</span></div>` : "");

  $("#right").onclick = async (e) => {
    const t = e.target;
    const n = byId.get(state.sel);
    const act = t.closest("[data-act]")?.dataset.act;
    if (act === "close") return select(null);
    if (act === "back") { const prev = state.trail.pop(); return select(prev, { fly: true, keepTrail: true }); }
    if (act === "isolate") { state.isolate = !state.isolate; refresh(); renderDetail(); if(state.view==="3d")fit(); return; }
    if (act === "frame") return flyTo(n);
    if (act === "tour") return startTour();
    if (act === "fly") return flyAlong(state.sel);
    if (state.tour && (act || t.closest("[data-dtab]"))) stopTour();
    const sg = t.closest("[data-sec-go]")?.dataset.secGo;
    if (sg) { state.focusSec = sg; focusSection(); return; }
    const dt = t.closest(".dtabs [data-dtab]")?.dataset.dtab || t.closest("[data-dtab-go]")?.dataset.dtabGo;
    if (dt) { if (dt === "walk") return startTour(0, false); state.dtab = dt; renderDetail(); return; }
    const pr = t.closest("[data-profile]");
    if (pr) { stopSim(); sim.profile = pr.dataset.profile; sim.picked = true; renderDetail(); return; }
    const sa = t.closest("[data-sim]")?.dataset.sim;
    if (sa === "run") { if (sim.run) { stopSim(); renderDetail(); } else runSim(n); return; }
    if (sa === "find") { stopSim(); sim.rps = Math.max(1, model(costOf(n.id), PROFILES[sim.profile]).cap * 1.15); renderDetail(); return; }
    const handoff = t.closest("[data-handoff],[data-assign]");
    if (handoff) {
      const id = handoff.dataset.handoff || handoff.dataset.assign;
      const finding = findings.find(f => f.id === id);
      if (!finding) return;
      if (handoff.dataset.assign) {
        const owner = prompt("Owner or team name for keel.json", finding.owner || "");
        if (owner?.trim()) {
          await copyText(JSON.stringify({owners:{[id]:owner.trim()}},null,2));
          handoff.textContent = "Merge into keel.json";
        }
        return;
      }
      const text = [finding.owner || "Team",finding.title,
        (finding.file || n.file || n.name) + " · line " + (finding.line || n.line || "?"), finding.fix].join("\n");
      if (navigator.share) {
        try { await navigator.share({title:"Keel review",text}); return; }
        catch (error) { if (error.name === "AbortError") return; }
      }
      await copyText(text);
      handoff.textContent = "Handoff copied";
      return;
    }
    const copy = t.closest("[data-copy]");
    if (copy) { await copyText(claudePrompt((findingsOf.get(n.id) || [])[+copy.dataset.copy])); copy.textContent = "✓ Copied: paste into your agent"; return; }
    const ci = t.closest("[data-copy-ideas]");
    if (ci) { await copyText(ideasPrompt(n, testIdeas(n))); ci.textContent = "✓ Copied: paste into your agent"; return; }
    const ct = t.closest("[data-copy-test]");
    if (ct) { await copyText(testPrompt(n)); ct.textContent = "✓ Copied: paste into your agent"; return; }
    const ign = t.closest("[data-ignore]");
    if (ign) { await copyText(`"${ign.dataset.ignore}"`); ign.textContent = "✓ Copied: add it to \"ignore\" in keel.json"; return; }
    const step = t.closest("[data-step]");
    if (step) {
      if (!state.tour) return startTour(+step.dataset.step, false);
      return tourMove(+step.dataset.step - state.tour.i);
    }
    const it = t.closest("[data-id]");
    if (it) select(it.dataset.id, { fly: true });
  };
  $("#right").addEventListener("input", (e) => {
    if (e.target.id === "rps") { sim.rps = Math.round(10 ** +e.target.value * 10) / 10; if (!sim.run) renderDetail(); return; }
    const k = e.target.dataset.param;
    if (k && e.target.value !== "" && +e.target.value > 0) { PROFILES[sim.profile][k] = +e.target.value; clearTimeout(sim.typing); sim.typing = setTimeout(() => { const el = document.activeElement?.dataset?.param; renderDetail(); if (el) $(`[data-param="${el}"]`)?.focus(); }, 500); }
  });
  async function copyText(s) { try { await navigator.clipboard.writeText(s); } catch { const ta = document.createElement("textarea"); ta.value = s; document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); } }


  // ================================================================ load simulator: what this flow does under traffic (an estimate from the code's shape)
  const DEFAULT_PROFILES = {
    dev:  { cores: 2, workers: 1, threads: 40, dbPool: 5,  dbMs: 2,   externalMs: 300, itemsPerList: 20, timeoutMs: 30000 },
    prod: { cores: 4, workers: 4, threads: 40, dbPool: 20, dbMs: 1.5, externalMs: 250, itemsPerList: 50, timeoutMs: 30000 },
  };
  // the team's sizes (keel.json → capacity.profiles, --infra). keel's built-in dev and prod are examples: shown only when
  // the team gave none (or a calibration file names them), and always labelled "example" (I31)
  const USER_PROFILES = G.config?.capacity?.profiles || {};
  const calibratedProfiles = new Set(Object.values(G.calibration || {}).flatMap((x) => Object.keys(x)));
  const builtIn = Object.keys(USER_PROFILES).length ? Object.keys(DEFAULT_PROFILES).filter((k) => calibratedProfiles.has(k)) : Object.keys(DEFAULT_PROFILES);
  const PROFILES = Object.fromEntries([...new Set([...Object.keys(USER_PROFILES), ...builtIn])]
    .map((k) => [k, { ...DEFAULT_PROFILES.prod, ...DEFAULT_PROFILES[k], ...(USER_PROFILES[k] || {}) }]));
  const isExample = (k) => !(k in USER_PROFILES) && k in DEFAULT_PROFILES;
  const profileLabel = (k) => (isExample(k) ? "example " + k : String(k).replace(/^infra\//, ""));
  const DEFAULT_PROFILE = (G.config?.capacity?.default in PROFILES && G.config.capacity.default)
    || Object.keys(USER_PROFILES).find((k) => !USER_PROFILES[k]?.server) || Object.keys(USER_PROFILES)[0] || "prod";
  // the size given for one server file (keel.json "server", a keel.server label, or an --infra name match)
  const profileFor = (server) => Object.keys(PROFILES).find((k) => server && PROFILES[k].server === server);
  const originalProfiles = JSON.stringify(PROFILES);
  const PARAMS = [["cores", "CPU cores"], ["workers", "worker processes"], ["threads", "threads / worker"], ["dbPool", "DB connections"],
    ["dbMs", "ms per DB query"], ["externalMs", "ms per outside call"], ["itemsPerList", "items per list"], ["timeoutMs", "timeout ms"]];
  const sim = { profile: DEFAULT_PROFILE, rps: 50, run: null, picked: false };

  // what one request through `id` costs: DB queries, loops, outside calls made while the person waits (work behind a job runs later)
  function costOf(id) {
    const seen = new Set([id]), st = [id];
    while (st.length) {
      const x = st.pop();
      for (const l of out.get(x)) {
        if (l.kind === "tests" || l.kind === "enqueues" || l.kind === "runs") continue;
        const y = idOf(l.target);
        if (!seen.has(y)) { seen.add(y); st.push(y); }
      }
    }
    // Redis and other key-value stores are not database queries: they get their own count
    let db = 0, kv = 0;
    for (const x of seen) for (const l of out.get(x)) if (l.kind === "reads" || l.kind === "writes") { if (byId.get(idOf(l.target))?.store) kv++; else db++; }
    const units = [...seen].map((x) => byId.get(x));
    const tables = units.filter((n) => n.k === "table" && !n.store);
    return {
      units: units.length, db, kv, tables, stores: units.filter((n) => n.k === "table" && n.store),
      loops: findings.filter((f) => f.rule === "performance.query-in-loop" && seen.has(f.node)),
      unbounded: findings.filter((f) => f.rule === "performance.unbounded-list" && seen.has(f.node)),
      ext: units.filter((n) => n.k === "external"),
      handler: units.find((n) => n.k === "handler"),
      jobs: [...seen].flatMap((x) => out.get(x).filter((l) => l.kind === "enqueues")).length,
    };
  }
  function model(c, p, { fixLoops = false, asyncExt = false } = {}) {
    const q = c.db + (fixLoops ? c.loops.length : c.loops.length * p.itemsPerList);
    const cpu = 1.2 + 0.12 * c.units + 0.08 * q + 0.02 * p.itemsPerList * c.unbounded.length;  // ms of CPU per request (rough)
    const lat = cpu + q * p.dbMs + (asyncExt ? 0 : c.ext.length * p.externalMs);
    const caps = { cpu: (p.cores * 1000) / cpu, database: q ? (p.dbPool * 1000) / (q * p.dbMs) : Infinity, workers: (p.workers * p.threads * 1000) / lat };
    const [bottleneck, cap] = Object.entries(caps).sort((a, b) => a[1] - b[1])[0];
    return { q, cpu, lat, caps, bottleneck, cap };
  }
  function at(m, p, rps) {
    const u = rps / m.cap;
    const p95 = u < 0.97 ? m.lat * (1 + (2.3 * u) / (1 - u)) : p.timeoutMs;
    return {
      u, cpuPct: Math.min(100, (rps * m.cpu) / (p.cores * 10)), dbPct: m.q ? Math.min(100, (rps * m.q * p.dbMs) / (p.dbPool * 10)) : 0,
      p95: Math.min(p95, p.timeoutMs), fail: u > 1 ? 1 - 1 / u : p95 >= p.timeoutMs ? 0.05 : 0,
    };
  }
  const fmtN = (x) => (x >= 1e6 ? (x / 1e6).toFixed(1) + "M" : x >= 1e4 ? Math.round(x / 1e3) + "k" : x >= 1000 ? (x / 1e3).toFixed(1) + "k" : x >= 10 ? Math.round(x) : x.toFixed(1));
  const fmtMs = (x) => (x >= 1000 ? (x / 1000).toFixed(1) + " s" : Math.round(x) + " ms");
  const WHY = {
    database: (c, m, p) => `the database runs out of connections: each request asks it ${m.q} time${m.q === 1 ? "" : "s"}` + (c.loops.length ? ` (${c.loops.map((f) => "`" + byId.get(f.node).name.split(".").pop() + "`").join(", ")} asks once per item)` : "") + `, and only ${p.dbPool} questions can be open at once`,
    workers: (c, m, p) => `every worker thread is busy waiting: a request takes ${fmtMs(m.lat)}` + (c.ext.length ? `, mostly waiting on ${c.ext.map((x) => x.name).join(", ")}` : "") + `, and there are only ${p.workers * p.threads} threads`,
    cpu: (c, m, p) => `the server's ${p.cores} CPU core${p.cores === 1 ? " is" : "s are"} fully busy: each request needs about ${m.cpu.toFixed(1)} ms of computing`,
  };
  function bottleneckNode(c, m) {
    if (m.bottleneck === "database") return c.tables.sort((a, b) => inc.get(b.id).length - inc.get(a.id).length)[0] || c.handler;
    if (m.bottleneck === "workers" && c.ext.length) return c.ext[0];
    return c.handler;
  }
  function loadAt(m,p,rps) {
    const points = G.calibration?.[state.sel]?.[sim.profile];
    const base = at(m,p,rps);
    if (!points || JSON.stringify(p)!==JSON.stringify(JSON.parse(originalProfiles)[sim.profile])) return base;
    return {...base,...calibrated(points,rps)};
  }
  function htop(p, m, rps, live) {
    const s = loadAt(m, p, rps);
    const jitter = (v) => Math.max(0, Math.min(100, v + (live ? (Math.random() - 0.5) * 10 : 0)));
    const bar = (label, v, color) => { const w = 28, f = Math.round((w * v) / 100);
      return `<div class="hb"><span>${label}</span><span class="tr">[<b style="color:${color}">${"|".repeat(f)}</b>${" ".repeat(w - f)}]</span><span>${v.toFixed(0).padStart(3)}%</span></div>`; };
    const col = (v) => (v > 90 ? STATE.high : v > 65 ? STATE.medium : STATE.ok);
    const cores = Array.from({ length: Math.min(Math.ceil(p.cores), 8) }, (_, i) => { const v = jitter(s.cpuPct); return bar(`CPU${i}`, v, col(v)); }).join("");
    const r = sim.run;
    return `<div class="htop">${cores}${bar("DB  ", jitter(s.dbPct), col(s.dbPct))}
      <div class="hs"><span>req/s <b>${fmtN(rps)}</b></span><span>load <b style="color:${col(s.u * 100)}">${(s.u * 100).toFixed(0)}%</b></span><span>p95 <b style="color:${s.p95 > 1000 ? STATE.high : "inherit"}">${fmtMs(s.p95)}</b></span><span>errors <b style="color:${s.fail ? STATE.high : STATE.ok}">${(s.fail * 100).toFixed(s.fail && s.fail < 0.1 ? 1 : 0)}%</b></span></div>
      ${r ? `<div class="hs"><span>sent <b>${r.sent.toLocaleString()}</b></span><span>ok <b style="color:${STATE.ok}">${r.ok.toLocaleString()}</b></span><span>failed <b style="color:${r.failed ? STATE.high : "inherit"}">${r.failed.toLocaleString()}</b></span><span>${r.t.toFixed(0)}s / 10s</span></div>` : ""}</div>`;
  }
  function loadBody(n) {
    // an endpoint opens on its own server's size, unless a size was picked by hand
    if (!sim.picked || !PROFILES[sim.profile]) sim.profile = profileFor(n.server) || DEFAULT_PROFILE;
    const p = PROFILES[sim.profile], c = costOf(n.id), m = model(c, p), s = loadAt(m, p, sim.rps);
    const fixes = [
      c.loops.length && { what: `Fetch the list in one query instead of once per item (${c.loops.length} place${c.loops.length > 1 ? "s" : ""})`, cap: model(c, p, { fixLoops: true }).cap },
      c.ext.length && { what: `Move the call to ${c.ext.map((x) => x.name).join(", ")} into a background job`, cap: model(c, p, { asyncExt: true }).cap },
      { what: `Double the server: ${p.cores * 2} cores, ${p.workers * 2} workers, ${p.dbPool * 2} DB connections`, cap: model(c, { ...p, cores: p.cores * 2, workers: p.workers * 2, dbPool: p.dbPool * 2 }).cap },
      (c.loops.length || c.ext.length) && { what: "Both code fixes together", cap: model(c, p, { fixLoops: true, asyncExt: true }).cap },
    ].filter(Boolean).sort((a, b) => b.cap - a.cap);
    const verdict = s.source ? `<b>${s.source}</b> p95 ${fmtMs(s.p95)} · ${(100*s.fail).toFixed(2)}% failures. CPU, bottlenecks and upgrades remain estimates.` : s.fail > 0 ? `<b style="color:${STATE.high}">${Math.round(s.fail * 100)}% of requests fail</b> with a 500 or a timeout, because ${WHY[m.bottleneck](c, m, p)}.`
      : s.u > 0.7 ? `<b style="color:${STATE.medium}">It still works but slows down</b> (p95 ${fmtMs(s.p95)}): ${WHY[m.bottleneck](c, m, p)}.`
      : `<b style="color:${STATE.ok}">It copes comfortably.</b> One request takes about ${fmtMs(m.lat)}.`;
    const observed = G.runtime?.routes.find(r => r.id === n.id);
    let comparison = "";
    if (observed) {
      const rate = G.runtime.seconds > 0 ? observed.count/G.runtime.seconds : 0;
      const expected = rate && at(m, p, rate);
      comparison = `<div class="callout"><b>Observed · ${observed.count} requests</b><br>p95 ${observed.p95} ms · ${observed.failed} errors (including client errors)
       <br>${expected ? "Model at "+rate.toFixed(2)+" req/s · p95 "+fmtMs(expected.p95)+" · "+(expected.fail*100).toFixed(1)+"% overload failures" : "Add --window-seconds for a rate comparison"}</div>`;
    }
    const points = G.calibration?.[n.id]?.[sim.profile];
    if (points) comparison += `<div class="callout"><b>Load calibration · ${points.length} samples</b><br>${fmtN(points[0].rps)}–${fmtN(points.at(-1).rps)} req/s · ${s.source || "Static estimate outside range or profile changed"}<details><summary>Check model against measurements</summary>${points.map(x=>`<p>${fmtN(x.rps)} req/s · p95 ${fmtMs(x.p95)} measured / ${fmtMs(at(m,p,x.rps).p95)} estimated · ${(x.fail*100).toFixed(2)}% failed</p>`).join("")}</details></div>`;
    if (p.replicas) comparison += `<div class="note">${p.replicas} replicas · ${p.cores} total cores · memory limit per replica ${esc(p.memoryLimit || "unknown")} · workers inferred</div>`;
    return comparison + `<div class="bento" style="padding:0 0 10px">
        <div class="card mint"><div class="cl">Static capacity estimate (req/s)</div><div>${pixels(fmtN(m.cap), "var(--accent)")}<div class="cs">≈ ${fmtN(m.cap * 5)} people active at once*</div></div></div>
        <div class="card"><div class="cl">First thing to give out</div><div><div style="font:600 18px var(--mono);color:${STATE.medium};margin-top:10px">${m.bottleneck === "database" ? "Database" : m.bottleneck === "cpu" ? "CPU" : "Worker threads"}</div><div class="cs">${m.q} DB queries · ${c.ext.length} outside call${c.ext.length === 1 ? "" : "s"} per request</div></div></div>
      </div>
      <div class="seg" style="margin:0 0 10px">${Object.keys(PROFILES).map((k) => `<button data-profile="${esc(k)}" class="${sim.profile === k ? "on" : ""}" ${PROFILES[k].server ? `title="the size of ${esc(PROFILES[k].server)}"` : ""}>${esc(profileLabel(k))} server</button>`).join("")}</div>
      ${isExample(sim.profile) ? `<div class="note" style="padding:0 0 10px"><b>Example sizes, not your server.</b> Add yours in <code>keel.json → capacity.profiles</code> or with <code>--infra</code>.</div>` : ""}
      <div class="simrow"><span>Traffic</span><input type="range" id="rps" min="0" max="6" step="0.01" value="${Math.log10(sim.rps)}"><b>${fmtN(sim.rps)} req/s</b></div>
      <div class="plain" style="margin:8px 0 10px">At <b>${fmtN(sim.rps)} requests a second</b> on the ${esc(profileLabel(sim.profile))} server: ${verdict}</div>
      <div id="simlive">${htop(p, m, sim.rps, !!sim.run)}</div>
      <div class="actions"><button class="btn ${sim.run ? "on" : ""}" data-sim="run">${sim.run ? "❚❚ Stop" : "▶ Send traffic for 10 s"}</button><button class="btn" data-sim="find">⌖ Find breaking point</button></div>
      <h3>What raises the ceiling</h3>
      ${fixes.map((f) => `<div class="lane" style="grid-template-columns:minmax(0,1fr) auto"><span style="text-transform:none;letter-spacing:0;font:12.5px/1.45 -apple-system,system-ui,sans-serif;color:var(--text)">${md(f.what)}</span><b style="font:600 12px var(--mono);color:${f.cap > m.cap * 1.5 ? STATE.ok : "var(--dim)"}">${fmtN(m.cap)} → ${fmtN(f.cap)} req/s</b></div>`).join("")}
      <h3>Server profile · ${esc(profileLabel(sim.profile))}</h3>
      <div class="params">${PARAMS.map(([k, l]) => `<label>${l}<input data-param="${k}" type="number" min="0" step="any" value="${p[k]}"></label>`).join("")}</div>
      <div class="note" style="padding:10px 0 0">*An estimate from the shape of the code (queries, loops, outside calls) and the server sizes above, not a measurement. Put your real dev and production sizes in <code>keel.json → capacity.profiles</code>, and confirm with a load test (k6, Locust) before you plan around it. People-at-once assumes each person triggers this flow every 5 seconds.</div>`;
  }
  function stopSim() { if (sim.run) { clearInterval(sim.run.timer); sim.run = null; state.simChip = null; refresh(); } }
  function runSim(n) {
    stopSim();
    const p = PROFILES[sim.profile], c = costOf(n.id), m = model(c, p), s = loadAt(m, p, sim.rps);
    const target = bottleneckNode(c, m);
    const flowLinks = [...(state.flow?.links || [])];
    sim.run = { sent: 0, ok: 0, failed: 0, t: 0 };
    sim.run.timer = setInterval(() => {
      const r = sim.run; if (!r) return;
      r.t += 0.25;
      const sent = Math.round((sim.rps / 4) * (0.9 + Math.random() * 0.2));
      const failed = Math.round(sent * s.fail);
      r.sent += sent; r.failed += failed; r.ok += sent - failed;
      for (let i = 0; i < Math.min(6, Math.ceil(sim.rps / 20)); i++) { const l = flowLinks[Math.floor(Math.random() * flowLinks.length)]; if (l) graph.emitParticle(l); }
      if (r.failed && target && Math.round(r.t * 4) % 4 === 0) { state.simChip = { id: target.id, text: `500 × ${fmtN(r.failed)} · ${m.bottleneck}` }; repaint(); }
      const live = $("#simlive"); if (live) live.innerHTML = htop(p, m, sim.rps, true);
      if (r.t >= 10) { clearInterval(r.timer); r.timer = null; const done = sim.run; sim.run = null; renderDetail(); sim.lastRun = done; }
    }, 250);
    renderDetail();
  }

  // ================================================================ request walkthrough
  // The reader follows actual graph edges. A sibling step can have a different caller.
  const actionNames = {
    renders:"Show a component", calls:"Run a function", http:"Send the request",
    handles:"Handle the request", depends:"Prepare a dependency", reads:"Read saved data",
    writes:"Change saved data", enqueues:"Schedule background work", runs:"Start a worker",
    external:"Contact another service", tests:"Run a test"
  };
  function stepSummary(s, n, parent) {
    const a = parent?.name, b = n.name;
    if (!parent) return n.k === "page" ? "The request starts on this screen. Follow the highlighted steps to see how the app reaches the server." : "This is the first unit Keel could trace for this path.";
    return ({
      renders: `${a} displays ${b} as part of the screen.`,
      calls: `${a} calls ${b} to perform part of its work.`,
      http: `${a} sends a ${n.method} request. The server receives it at the route above.`,
      handles: `The server routes ${a} to ${b}. This function handles the request.`,
      depends: `Before ${a} can run, the server asks ${b} for a value or a check.`,
      reads: `${a} looks up records in ${b}. This step reads stored data.`,
      writes: `${a} can change records in ${b}. Check that tests verify the saved result.`,
      external: `${a} contacts ${b}. The response depends on a service outside this codebase.`,
      enqueues: `${a} places work on ${b} so a worker can process it later.`,
      runs: `A worker picks up ${a} and runs ${b}.`,
      tests: `The test ${a} exercises ${b}.`
    })[s.edge] || `${a} reaches ${b}.`;
  }
  // Reuse the map renderer. Keep positions stable as the reader moves between calls.
  function sizeTourMap() {
    const windowEl = $("#tour .map-window");
    if (!state.tour || !windowEl) return;
    const {x,y,width,height}=windowEl.getBoundingClientRect();
    const host=$("#graph");
    const steps=state.tour.mode!=="3d";
    Object.assign(host.style,{left:x+"px",top:y+"px",width:width+"px",height:height+"px",overflow:"hidden",visibility:steps?"hidden":""});
    if(steps){graph.pauseAnimation();return wireBoard();}
    graph.resumeAnimation();
    graph.width(width).height(height);
    followStep(0);
  }
  // 3D: keep the current step and the one it came from in the middle, close enough to read
  function followStep(ms=650) {
    const t=state.tour, s=t?.cur;
    if(!s)return;
    const a=t.points.get(s.id), b=t.points.get(s.from)||a;
    const cx=(a.x+b.x)/2, cy=(a.y+b.y)/2, cz=(a.z+b.z)/2;
    const span=Math.max(260,Math.hypot(a.x-b.x,a.y-b.y)*1.9);
    graph.cameraPosition({x:cx,y:cy+span*.32,z:cz+span*1.15},{x:cx,y:cy,z:cz},ms);
  }
  // Steps: where this step came from, the step itself (with other branches beside it) and what it calls next
  const TB_COLORS=["#83baff","#b09bff","#62e8c5","#f5bb73","#77ceef","#b4de7e"];
  const VERB={renders:"shows",calls:"calls",http:"HTTP request",handles:"handled by",depends:"needs first",reads:"reads",
    writes:"writes",external:"calls out to",enqueues:"queues",runs:"runs",tests:"tests"};
  function tourBoard(t) {
    const s=t.steps[t.i], n=byId.get(s.id);
    const at=new Map(t.steps.map((x,i)=>[x,i]));
    const card=(step)=>{
      const i=at.get(step), u=byId.get(step.id), f=Math.min(u.layer??3,5);
      const kind=i===t.i?"now":i<t.i?"done":i===t.i+1?"next":"later";
      return `<button class="tb-card ${kind}" data-step="${i}" data-unit="${esc(step.id)}" style="--t:${TB_COLORS[f]}" title="${esc(u.name)}">
        <i>${kind==="done"?"✓":String(i+1).padStart(2,"0")}</i><div><small>${esc(LAYERS[u.layer]?.name||"")} · ${esc(KINDS[u.k]?.label||u.kind)}</small>
        <strong>${esc(shortName(u))}</strong></div></button>`;
    };
    const parent=s.from?t.steps.find(x=>x.id===s.from):null;
    const sibs=parent?t.steps.filter(x=>x.from===s.from):[s];
    const me=sibs.indexOf(s), row=sibs.slice(Math.max(0,me-1),me+2);
    const kids=t.steps.filter(x=>x.from===s.id).slice(0,4);
    const next=t.steps[t.i+1];
    const group=(cap,html)=>`<div class="tb-group"><small>${cap}</small><div class="tb-row">${html}</div></div>`;
    const floors=[...new Set(t.steps.map(x=>byId.get(x.id).layer))].sort((a,b)=>a-b);
    t.wires=[...(parent?row.map(x=>[parent.id,x.id,x.edge,x===s]):[]),...kids.map(x=>[s.id,x.id,x.edge,x===next])];
    return `<div class="tourBoard"><div class="tb-top"><div class="tb-floors" aria-label="Floors this request passes through">${floors.map(l=>
        `<span class="${l===n.layer?"on":""}" style="--t:${TB_COLORS[Math.min(l,5)]}">${esc(LAYERS[l]?.name||"")}</span>`).join("<b>›</b>")}</div>
        <div class="tb-mode" role="group" aria-label="How to show the path"><button data-mode="path" aria-pressed="true">Steps</button><button data-mode="3d" aria-pressed="false">3D</button></div></div>
      <div class="tb-stage"><svg aria-hidden="true"></svg>
        ${parent?group("Came from",card(parent)):group("Start","<span class=\"tb-note\">The request starts here.</span>")}
        ${group(row.length>1?"Now · other branches beside it run separately":"Now",row.map(card).join(""))}
        ${kids.length?group("Calls next",kids.map(card).join("")):group("Then",next?`<span class="tb-note">This branch ends here. Next, the path continues from <b>${esc(shortName(byId.get(next.from)||byId.get(next.id)))}</b>.</span>`:"<span class=\"tb-note\">End of the path.</span>")}
      </div></div>`;
  }
  function wireBoard() {
    const t=state.tour, stage=$("#tour .tb-stage");
    if(!t||!stage||!stage.clientWidth)return;
    const svg=stage.querySelector("svg"), o=stage.getBoundingClientRect();
    const box=id=>stage.querySelector(`[data-unit="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    svg.innerHTML=(t.wires||[]).map(([a,b,kind,hot],i)=>{
      const p=box(a), q=box(b);
      if(!p||!q)return "";
      const x=p.left+p.width/2-o.left+stage.scrollLeft, y=p.bottom-o.top+stage.scrollTop, u=q.left+q.width/2-o.left+stage.scrollLeft, v=q.top-o.top+stage.scrollTop, m=(y+v)/2;
      const d=`M${x} ${y} C${x} ${m} ${u} ${m} ${u} ${v}`;
      const col=hot?"#7ff0cf":"#53647c";
      return `<path d="${d}" fill="none" stroke="${col}" stroke-width="${hot?2:1.3}" ${hot?"":'stroke-dasharray="4 5"'}/>
        <circle cx="${u}" cy="${v}" r="3" fill="${col}"/>
        <text x="${(x+u)/2+8}" y="${m+4}" class="${hot?"hot":""}">${esc(VERB[kind]||kind||"")}</text>
        ${hot?`<circle r="3.2" fill="${col}"><animateMotion path="${d}" dur="1.6s" begin="-${i*.4}s" repeatCount="indefinite"/></circle>`:""}`;
    }).join("");
  }
  function prepareTourMap(t) {
    const rows = LAYERS.map(()=>[]);
    t.points=new Map();
    for(const s of t.steps) rows[byId.get(s.id).layer].push(s);
    const occupied=rows.map((row,i)=>row.length?i:-1).filter(i=>i>=0);
    const center=(occupied[0]+occupied.at(-1))/2;
    for(const [layer,row] of rows.entries()) row.forEach((s,i)=>{
      const x=(i-(row.length-1)/2)*Math.min(116,580/Math.max(1,row.length-1));
      const y=(center-layer)*145;
      const z=state.view==="2d"?0:(i%3-1)*40;
      t.points.set(s.id,{...byId.get(s.id),x,y,z,fx:x,fy:y,fz:z});
    });
    t.route=t.steps.filter(s=>s.from).map(s=>({source:s.from,target:s.id,kind:s.edge}));
    t.saved=graph.graphData();
    t.spin=controls.autoRotate;
    controls.autoRotate=false;
    bloom.enabled=false;
    graph.resumeAnimation();
    graph.graphData({nodes:[...t.points.values()],links:t.route});
    sizeTourMap();
    t.observer=new ResizeObserver(sizeTourMap);
    t.observer.observe($("#tour .map-window"));
  }
  function pinTourLabels() {
    const t=state.tour;
    if(!t?.cur || t.mode!=="3d") return;
    const area=$("#tour .map-window");
    const w=area.clientWidth,h=area.clientHeight,placements=[];
    for(const el of area.querySelectorAll("[data-pin]")){
      const n=t.points.get(el.dataset.pin);
      const pos=graph.graph2ScreenCoords(n.x,n.y,n.z);
      const offset=el.classList.contains("current")?18:-el.offsetHeight-18;
      const x=Math.max(4,Math.min(w-el.offsetWidth-4,pos.x-el.offsetWidth/2));
      const y=Math.max(4,Math.min(h-el.offsetHeight-54,pos.y+offset));
      placements.push([el,x,y]);
    }
    for(const [el,x,y] of placements)el.style.transform=`translate3d(${x}px,${y}px,0)`;
  }
  function transferNotes(s,n,parent) {
    const index=s.line-(parent?.codeStart||parent?.line||1);
    const call=parent?.code?.split("\n")[index]?.trim();
    const body=call?.match(/body\s*:\s*JSON\.stringify\(([^)]+)\)/)?.[1];
    const notes={
      http: body ? `The client serializes ${body} as JSON. The field values are only known when the request runs.` : "The route identifies the destination. Actual request values are unavailable in a source map.",
      handles:"The handler receives the incoming request. Its dependencies can run before the function body.",
      depends:"The result is supplied to the handler. If this dependency rejects the request, later work may never run.",
      reads:"The caller uses the result of this lookup. Actual rows and values are private to the running system.",
      writes:"This statement can modify stored records. A later rollback can still undo a change.",
      enqueues:"The producer submits work. A worker can finish it after the response has returned.",
      external:"The map stops at this service boundary. A runtime trace is needed to see the response.",
      renders:"The component receives the inputs set by its parent. A user action may trigger later calls.",
      calls:"The call site below shows the arguments available in source. The return value depends on the execution path.",
    };
    const note=notes[s.edge] || (parent ? stepWhy(s) : "Use Next to follow this feature. The bright node marks the current step. Click another node to jump there.");
    return `<section class="payload"><small>${parent?"What gets passed":"How to follow this path"}</small>${esc(note)}${call ? `<code>${esc(call.slice(0,240))}</code>` : ""}</section>`;
  }
  // ================================================================ fly along a request in 3D
  function flyAlong(id) {
    if (!id) return;
    stopFly();
    if (state.sel !== id) select(id);
    const steps = walkthrough(id).filter((s) => byId.get(s.id));
    if (!steps.length) return;
    const wasOther = state.view !== "3d";
    if (wasOther) applyView("3d");
    state.fly = { root: id, steps, i: 0, playing: true, timer: 0 };
    const bar = document.createElement("div");
    bar.id = "flyBar"; bar.setAttribute("role", "region"); bar.setAttribute("aria-label", "Fly along this request");
    bar.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.fly === "prev") flyStep(state.fly.i - 1, false);
      if (b.dataset.fly === "next") flyStep(state.fly.i + 1, false);
      if (b.dataset.fly === "play") flyPlay();
      if (b.dataset.fly === "stop") stopFly();
    };
    document.body.append(bar);
    setTimeout(() => flyStep(0), wasOther ? 900 : 80);  // let a fresh 3D layout settle first
  }
  function flyPlay() {
    const f = state.fly; if (!f) return;
    f.playing = !f.playing;
    if (f.playing && f.i >= f.steps.length - 1) f.i = -1;
    flyStep(f.i + (f.playing ? 1 : 0), f.playing);
  }
  function flyStep(i, keepPlaying = state.fly?.playing) {
    const f = state.fly; if (!f) return;
    f.i = Math.max(0, Math.min(f.steps.length - 1, i));
    f.playing = !!keepPlaying && f.i < f.steps.length - 1;
    const s = f.steps[f.i], n = byId.get(s.id), from = byId.get(s.from);
    state.focus = n.id;
    controls.autoRotate = false;
    repaint();
    if (Number.isFinite(n.x)) {
      const a = from && Number.isFinite(from.x) ? from : n;
      const c = { x: (n.x + a.x) / 2, y: (n.y + a.y) / 2, z: ((n.z || 0) + (a.z || 0)) / 2 };
      const d = Math.max(360, Math.hypot(n.x - a.x, n.y - a.y, (n.z || 0) - (a.z || 0)) * 2.3);
      graph.cameraPosition({ x: c.x, y: c.y + d * 0.35, z: c.z + d }, c, document.body.classList.contains("motion") ? 0 : 1100);
    }
    $("#flyBar").innerHTML = `<div class="fb-where"><small>Fly along · step ${f.i + 1} of ${f.steps.length}</small>
        <strong><span style="color:${floorColor(n.layer)}">${esc(LAYERS[n.layer]?.name || "")}</span> · ${esc(shortName(n))}</strong>
        <em>${from ? esc(shortName(from)) + " " + esc(VERB_3D[s.edge] || s.edge || "reaches") + " it" : "Where the request starts"}</em></div>
      <div class="fb-ctl"><button data-fly="prev" ${f.i ? "" : "disabled"} aria-label="Previous step">←</button>
        <button data-fly="play" class="primary">${f.playing ? "Pause" : f.i >= f.steps.length - 1 ? "Replay" : "Play"}</button>
        <button data-fly="next" ${f.i < f.steps.length - 1 ? "" : "disabled"} aria-label="Next step">→</button>
        <button data-fly="stop" aria-label="Stop flying">✕</button></div>
      <progress max="${f.steps.length}" value="${f.i + 1}"></progress>`;
    clearTimeout(f.timer);
    if (f.playing) f.timer = setTimeout(() => flyStep(f.i + 1, true), 2200);
  }
  function stopFly() {
    const f = state.fly; if (!f) return;
    clearTimeout(f.timer); state.fly = null; state.focus = null;
    $("#flyBar")?.remove();
    repaint();
  }
  const VERB_3D = { renders: "shows", calls: "calls", http: "sends an HTTP request to", handles: "is handled by", depends: "needs", reads: "reads",
    writes: "writes", external: "calls out to", enqueues: "queues", runs: "runs", tests: "tests" };

  function startTour(index = 0, playing = false) {
    if (!state.sel) return;
    if (state.tour) stopTour();
    stopSim();
    clearTimeout(state.fitTimer); state.fitPending = false;
    const steps = walkthrough(state.sel);
    state.tour = {root:state.sel, steps, i:Math.max(0, Math.min(index, steps.length - 1)), playing, delay:2000, mode:localStorage.getItem("keel.tourMode")==="3d"?"3d":"path"};
    document.body.classList.add("touring");
    const panel = $("#tour");
    panel.classList.add("open");
    panel.innerHTML = `<header class="reader-head"><div>
      <small>Request walkthrough &nbsp; · &nbsp; Inferred from code</small>
      <strong>${esc(byId.get(state.sel).name)}</strong>
      <progress max="${steps.length}"></progress></div>
      <button data-t="link" title="copy a link that opens this step">Copy link</button><button data-t="stop">Exit ×</button></header>
      <div class="reader"><nav class="steps" aria-label="Request path">
        ${steps.map((s,i) => {
          const n = byId.get(s.id);
          return `<button data-step="${i}"><b>${String(i+1).padStart(2,"0")}</b><span><small>${esc(LAYERS[n.layer].name)} · ${esc(s.via)}</small>${esc(n.name)}</span></button>`;
        }).join("")}
      </nav><div class="map-window"></div><div class="read-pane"><article aria-live="polite"></article></div></div>
      <footer class="reader-controls"><div><button data-t="prev">← Back</button><button class="primary" data-t="next">Next →</button></div>
      <span class="position"></span><div><button data-t="play">Play</button><select aria-label="Time per step"><option selected value="2000">2 sec</option><option value="5000">5 sec</option><option value="9000">9 sec</option></select></div></footer>`;
    prepareTourMap(state.tour);
    panel.querySelector("select").onchange = e => { state.tour.delay = Number(e.target.value); schedule(); };
    showStep();
    panel.querySelector("[data-t=next]:not(:disabled),[data-t=stop]")?.focus({preventScroll:true});
  }
  function schedule() {
    const t = state.tour;
    if (!t) return;
    clearTimeout(t.timer);
    if (t.playing) t.timer = setTimeout(() => {
      if (state.tour !== t || !t.playing) return;
      t.i++; showStep();
    }, t.delay);
  }
  function stopTour() {
    if (!state.tour) return;
    const t=state.tour;
    t.observer.disconnect();
    clearTimeout(t.timer); state.tour = null; state.focus = null;
    controls.autoRotate=t.spin;
    bloom.enabled=theme().bloom>0 && $("#glow").checked;
    $("#graph").removeAttribute("style");
    graph.graphData(t.saved);
    document.body.classList.remove("touring");
    $("#tour").classList.remove("open");
    $("#tour").replaceChildren();
    if(state.view==="3d")graph.resumeAnimation();else graph.pauseAnimation();
    graph.width(innerWidth).height(innerHeight);
    refresh(); fit();
  }
  function showStep() {
    const t=state.tour, s=t.steps[t.i], n=byId.get(s.id), parent=byId.get(s.from);
    const next=t.steps[t.i+1], panel=$("#tour");
    t.cur=s; state.focus=n.id;
    repaint();
    graph.linkColor(linkColor).linkWidth(graph.linkWidth())
      .linkDirectionalParticles(graph.linkDirectionalParticles()).linkDirectionalArrowLength(graph.linkDirectionalArrowLength());
    const pin=(unit,active)=>`<button data-pin="${esc(unit.id)}" class="${active?"current":""}">${active?"Now":"From"} · ${esc(unit.name)}</button>`;
    if(t.mode!=="3d"){
      panel.querySelector(".map-window").innerHTML=tourBoard(t);
      requestAnimationFrame(wireBoard);
    }else{
    panel.querySelector(".map-window").innerHTML=`<span class="map-hint">Drag to rotate · Select a step</span>
      <div class="tb-mode floating" role="group" aria-label="How to show the path"><button data-mode="path" aria-pressed="false">Steps</button><button data-mode="3d" aria-pressed="true">3D</button></div>${parent ? pin(parent,false):""}${pin(n,true)}`;
    const strip=document.createElement("div");
    strip.className="tourTrail";
    for(const [idx,label] of [[t.i-1,"Previous"],[t.i,"Now"],[t.i+1,"Next"]]){
      if(!t.steps[idx])continue;
      const b=document.createElement("button");
      b.dataset.step=idx;
      const name=byId.get(t.steps[idx].id).name;
      b.textContent=label+" · "+name;b.title=name;b.disabled=idx===t.i;
      strip.append(b);
    }
    panel.querySelector(".map-window").append(strip);
    pinTourLabels();
    followStep();
    }
    if (!next) t.playing=false;

    const issue=findingsOf.get(n.id)?.[0];
    const source=parent && s.line ? parent : n;
    panel.querySelector("article").innerHTML=`
      <div class="eyeline">${esc(LAYERS[n.layer].name)} · ${esc(KINDS[n.k]?.label||n.kind)}</div>
      <h2>${esc(actionNames[s.edge] || (n.k==="page" ? "Start on the screen" : "Start here"))}</h2>
      <div class="stepName">${esc(n.name).replaceAll("/","<wbr>/")}</div>
      <p>${esc(stepSummary(s,n,parent))}</p>
      ${transferNotes(s,n,parent)}
      ${n.doc ? `<p>${esc(n.doc.slice(0,220))}</p>` : ""}
      ${source.file ? `<small>${esc(source.file)}${s.line || source.line ? ":"+(s.line || source.line) : ""}</small>` : ""}
      ${issue ? `<p>${md(issue.title)}</p>` : ""}
      <div class="reader-actions">
        ${issue ? '<button class="warn" data-inspect="issues">Why is this flagged? →</button>' : ""}
        ${n.tests !== undefined ? `<button data-inspect="tests">${n.tests ? plural(n.tests,"linked test") : "Review test gap"} →</button>` : ""}
        ${n.code || n.cc !== undefined ? '<button data-inspect="code">View code ↗</button>' : ""}
      </div>
      <div class="next-up">${next ? `Next ·  <strong>${esc(byId.get(next.id).name)}</strong>` : "End of this path. Replay it or return to the map."}
      <small>Branches can run separately. Each unit appears once.${t.steps.length>=80?" Showing the first 80 steps.":""}</small></div>`;
    panel.querySelector(".read-pane").scrollTop=0;
    panel.querySelector("[aria-current]")?.removeAttribute("aria-current");
    const row=panel.querySelector(`[data-step="${t.i}"]`);
    row.setAttribute("aria-current","true");
    panel.querySelectorAll(".steps [data-step]").forEach(b=>b.classList.toggle("complete",+b.dataset.step<t.i));
    row.scrollIntoView({block:"nearest"});
    panel.querySelector("progress").value=t.i+1;
    panel.querySelector(".position").textContent="Step "+(t.i+1)+" of "+t.steps.length;
    panel.querySelector("[data-t=prev]").disabled=!t.i;
    panel.querySelector("[data-t=next]").disabled=!next;
    panel.querySelector("[data-t=play]").textContent=t.playing?"Pause":next?"Play":"Replay";
    schedule();
  }
  function tourMove(d) {
    const t=state.tour;
    t.i=Math.max(0,Math.min(t.steps.length-1,t.i+d));
    t.playing=false; showStep();
  }
  $("#tour").onclick = e => {
    const b=e.target.closest("button"), t=state.tour;
    if (!b || !t) return;
    if (b.dataset.mode) { t.mode=b.dataset.mode; localStorage.setItem("keel.tourMode",t.mode); sizeTourMap(); return showStep(); }
    if (b.dataset.pin) return tourMove(t.steps.findIndex(s=>s.id===b.dataset.pin)-t.i);
    if (b.dataset.step !== undefined) return tourMove(Number(b.dataset.step)-t.i);
    if (b.dataset.inspect) return select(t.cur.id,{fly:true,dtab:b.dataset.inspect});
    if (b.dataset.t==="prev") return tourMove(-1);
    if (b.dataset.t==="next") return tourMove(1);
    if (b.dataset.t==="play") {
      if (t.i===t.steps.length-1) t.i=0;
      t.playing=!t.playing; showStep();
    }
    if (b.dataset.t==="link") { copyText(shareLink()).then(()=>{b.textContent="Link copied";setTimeout(()=>b.textContent="Copy link",1600)}); return; }
    if (b.dataset.t==="stop") {stopTour(); renderDetail(); $("#right [data-act=tour]")?.focus();}
  };

  // ================================================================ bottom bar: a key for the current colours, and a few switches
  $("#bar").innerHTML = `<div class="key" id="key"></div>
    <div class="ctrl">
      <label>Colour <select id="colorMode"><option value="floor">by floor</option>${G.diff ? `<option value="change">change</option>` : ""}
        <option value="issues">issues</option>${cov ? `<option value="coverage">test coverage</option>` : ""}<option value="owner">owner</option><option value="churn">hot spots</option></select></label>
      <details class="viewSet"><summary title="what the 3D view shows">View ▾</summary><div class="viewPop">
      <label>Show <select id="detail"><option value="key">key units</option><option value="all">${nodes.length > 3000 ? `everything (${fmtN(nodes.length)})` : "everything"}</option></select></label>
      <label>Labels <select id="labels"><option value="key">key</option><option value="all">all</option><option value="none">none</option></select></label>
      <label><input type="checkbox" id="spin" ${localStorage.getItem("keel.spin") === "0" ? "" : "checked"}> spin</label>
      <label><input type="checkbox" id="glow" ${localStorage.getItem("keel.glow") === "1" ? "checked" : ""}> glow</label>
      </div></details>
    </div>`;
  document.addEventListener("pointerdown", (e) => { const d = $("#bar .viewSet[open]"); if (d && !d.contains(e.target)) d.open = false; });
  function renderKey() {
    const dot = (c, l) => `<span><span class="dot" style="color:${c}"></span>${l}</span>`;
    const keys = {
      floor: LAYERS.slice(0, 5).map((l, i) => dot(floorColor(i), `${i + 1} ${esc(l.name)}`)),
      issues: [dot(SEV.high, "high"), dot(SEV.medium, "medium"), dot(SEV.low, "low"), dot(theme().dim, "no issue")],
      coverage: [dot(STATE.ok, "tested"), dot(STATE.high, "untested entry point"), dot("#7a3a30", "untested code")],
      change: [dot(STATE.added, "added"), dot(STATE.modified, "modified"), dot(STATE.removed, "removed"), dot(STATE.impacted, "affected")],
      owner: authors.slice(0, 6).map((a) => dot(authorColor(a), esc(a))),
      churn: [dot(heat(0.1), "rarely changed"), dot(heat(0.6), "often"), dot(heat(1), "constantly")],
    };
    $("#key").innerHTML = (keys[state.colorMode] || []).join("");
  }
  function syncControls() { $("#colorMode").value = state.colorMode; $("#labels").value = state.labels; $("#detail").value = state.detail; }
  $("#detail").onchange = (e) => { state.detail = e.target.value; localStorage.setItem("keel.detail", state.detail); if (state.view === "2d") layout2d(); refresh(); fit(); };
  $("#colorMode").onchange = (e) => { state.colorMode = e.target.value; state.author = null; if (state.colorMode === "coverage") state.hiddenFloors.delete(5); refresh(); renderList(); };
  $("#labels").onchange = (e) => { state.labels = e.target.value; refresh(); };
  $("#glow").onchange = (e) => { localStorage.setItem("keel.glow", e.target.checked ? "1" : "0"); bloom.enabled = e.target.checked && theme().bloom > 0; };
  $("#spin").onchange = (e) => { localStorage.setItem("keel.spin", e.target.checked ? "1" : "0"); controls.autoRotate = e.target.checked && state.view !== "2d" && !document.body.classList.contains("motion"); };

  addEventListener("keydown", (e) => {
    if (["INPUT","SELECT"].includes(e.target.tagName) && e.key !== "Escape") return;
    if (state.tour && e.key === " " && e.target.tagName !== "BUTTON") { e.preventDefault(); $("#tour [data-t=play]").click(); return; }
    if (state.tour && e.key === "/") return;
    if (e.key === "/") { e.preventDefault(); $("#q").focus(); }
    if (state.fly && ["ArrowRight","ArrowLeft"," "].includes(e.key) && !e.target.matches?.("input, select, textarea, [contenteditable]") && !(e.key === " " && e.target.tagName === "BUTTON")) {
      e.preventDefault(); return e.key === " " ? flyPlay() : flyStep(state.fly.i + (e.key === "ArrowRight" ? 1 : -1), false);
    }
    if (e.key === "Escape" && state.fly) { stopFly(); return; }
    if (e.key === "Escape") {
      if (document.activeElement === $("#q")) $("#q").blur();
      else if (state.tour) { stopTour(); renderDetail(); }
      else if (state.view === "map" && window.keelAtlas?.state.stack.length) return;  // the Map goes up a level first
      else select(null);
    }
    if (state.tour && e.key === "ArrowRight") tourMove(1);
    if (state.tour && e.key === "ArrowLeft") tourMove(-1);
    if (!state.tour && ["1", "2", "3", "4"].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); applyView(["map", "3d", "system", "city"][+e.key - 1]); }
  });
  addEventListener("resize", () => { if(state.tour) return sizeTourMap(); graph.width(innerWidth).height(innerHeight); bloom.setSize(innerWidth, innerHeight); });

  // Offer a shortcut for the example shop only.
  if (G.meta.name === "shop" && byId.has("ep:POST /api/orders/checkout") && !$("#jump")) {
    const jump = document.createElement("button");
    jump.id = "jump";
    jump.innerHTML = "Trace checkout <span>Start walkthrough →</span>";
    jump.onclick = () => { select("ep:POST /api/orders/checkout"); startTour(); };
    $("#tabs").after(jump);
  }
  // Share links: ?view=3d&tab=issues#unit, and ?walk&step=4#unit for one walkthrough step. A comparison is its own page.
  // Preserve bookmarks from the retired local preview.
  const LINK = new URLSearchParams(location.search);
  if (LINK.has("lab")) {
    LINK.delete("lab");
    if (!LINK.has("view")) LINK.set("view", "3d");
    history.replaceState(history.state, "", "?" + LINK + location.hash);
  }
  function shareLink() {
    const u = new URL(location.href), p = new URLSearchParams();
    p.set("view", state.view);
    if (state.tab && state.tab !== "brief") p.set("tab", state.tab);
    if (state.tour) p.set("step", state.tour.i + 1);
    const id = state.tour?.root || state.sel;
    u.search = (state.tour ? "walk&" : "") + p.toString();
    u.hash = id ? encodeURIComponent(id) : "";
    return u.toString();
  }
  // Do not request branch discovery behind a full-screen Skyline deep link.
  if (LINK.get("view")==="city") {
    state.tab="brief";
    state.view=LINK.get("from")==="3d"?"3d":"map";
  }
  const linkTab = LINK.get("tab");
  renderTabs();  // the tab bar first, so a shared link's tab can be found in it
  if (linkTab && document.querySelector(`#tabs [data-tab="${CSS.escape(linkTab)}"]`)) goTab(linkTab);
  renderTabs(); renderList(); syncControls();
  window.keel = { graph, select, state, byId, startTour, goTab, applyView, showIssue, fit, refresh, repaint, flowOf, costOf, PROFILES, DEFAULT_PROFILE, profileFor, profileLabel, isExample, link: shareLink };
  applyView(LINK.has("simulate") ? "system" : VIEWS[LINK.get("view")] && !VIEWS[LINK.get("view")].hidden ? LINK.get("view") : state.view);
  scheduleLabels();
  // loading screen: every step done, then fade out
  for (const [id, cls] of [["#boot-s1", "done"], ["#boot-s2", "done"], ["#boot-s3", "done"]]) { const el = $(id); if (el) el.className = cls; }
  window.loadStage?.(4,"Workspace ready");
  $("#boot").classList.add("ready");
  requestAnimationFrame(() => $("#boot").classList.add("gone"));
  const fromHash = decodeURIComponent(location.hash.slice(1));
  if (fromHash && byId.has(fromHash)) {
    if (LINK.has("walk")) {
      if (state.view === "system") applyView("3d");
      select(fromHash); startTour(Math.max(0, (parseInt(LINK.get("step"), 10) || 1) - 1));
    } else state.deepLinkTimer = setTimeout(() => select(fromHash, { fly: true }), state.view==="3d"?420:0);
  }
  window.keel = { graph, select, state, byId, startTour, goTab, applyView, showIssue, fit, refresh, repaint, flowOf, costOf, PROFILES, DEFAULT_PROFILE, profileFor, profileLabel, isExample, link: shareLink };

  // A served map follows git (keel analyze --serve): when the branch or its base moves, the server maps the code
  // again in the background and this page reloads itself on the same tab, unit and view, Skyline included.
  // Other branches moving only refresh the list of pull requests.
  const kept = JSON.parse(sessionStorage.getItem("keel.liveState") || "null");
  if (kept) {
    sessionStorage.removeItem("keel.liveState");
    if (kept.tab && kept.tab !== state.tab) goTab(kept.tab);
    if (kept.sel && byId.has(kept.sel)) select(kept.sel);
    // city.js loads after this file
    const city = () => window.keelCity?.open({mode: kept.city});
    if (kept.city) document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", city) : city();
  }
  function reloadKept() {
    const city = document.querySelector("#city");
    sessionStorage.setItem("keel.liveState", JSON.stringify({tab: state.tab, sel: state.sel || null, city: city ? city.dataset.mode || "districts" : null}));
    location.reload();
  }
  // Never pull the page away from someone typing, choosing, building a comparison or on the guided tour.
  const busy = () => state.building || state.mergeBuilding || document.querySelector("#city.touring") ||
    document.activeElement?.tagName === "SELECT" || (["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName) && document.activeElement.value);
  if (!G.meta.staticDemo && location.protocol.startsWith("http")) {
    let refs = null, badge = null;
    const follow = async () => {
      let live = null;
      try { const r = await fetch("/__keel/live", {cache: "no-store"}); if (r.ok) live = await r.json(); } catch {}
      if (!live) { if (refs !== null) setTimeout(follow, 10000); return; } // this server does not follow git
      if (!G.meta.live) {
        if (!badge) { $("#meta").insertAdjacentHTML("afterend", `<span class="live" id="followBadge"></span>`); badge = $("#followBadge"); }
        badge.textContent = live.building ? "● updating" : "● live";
        badge.title = live.error ? "Could not map the latest commit: " + live.error : live.building ? "The branch moved. Updating the map…" : "Updates by itself when the branch or its base moves";
      }
      if (!ROOT && live.build && G.meta.build && live.build !== G.meta.build && !live.building && !busy()) return reloadKept();
      if (refs !== null && live.refs !== refs && state.refs !== undefined) loadRefs(true);
      refs = live.refs;
      setTimeout(follow, 3000);
    };
    follow();
  }

  // keel watch: the map reloads itself when the code changes, on the same tab and the same unit
  const liveTab = sessionStorage.getItem("keel.liveTab");
  if (liveTab) { sessionStorage.removeItem("keel.liveTab"); if (liveTab !== state.tab) goTab(liveTab); }
  if (G.meta.live && location.protocol.startsWith("http")) {
    let version = null;
    const poll = async () => {
      try {
        const r = await fetch("live.json", { cache: "no-store" });
        if (r.ok) {
          const live = await r.json();
          if (G.runtime?.live) {
            const updates = await fetch("activity.json", {cache:"no-store"});
            if (updates.ok) {
              G.runtime = await updates.json();
              window.dispatchEvent(new Event("keel:activity"));
              const badge = $('#tabs [data-tab="evidence"] .n');
              if (badge) badge.textContent=G.runtime.routes.length;
              if (state.tab==="work" && !$("#list").contains(document.activeElement)) renderList();
              if (state.tab === "evidence" && ["Traffic","Traces"].includes(monitorPage) && !$("#list details[open]") && !$("#list").contains(document.activeElement)) renderList();
              if (state.dtab === "load" && state.sel && !sim.run && !$("#right").contains(document.activeElement)) renderDetail();
            }
          }
          if (version === null) {
            version = live.v;
            $("#meta").insertAdjacentHTML("afterend", `<span class="live" title="keel watch: the map updates when you save a file">● live</span>`);
          } else if (live.v !== version) {
            sessionStorage.setItem("keel.liveTab", state.tab);
            location.reload();
            return;
          }
        } else if (version === null) return; // not served by keel watch: stop asking
      } catch { if (version === null) return; }
      setTimeout(poll, 1500);
    };
    poll();
  }
})();
