// The change-first home: open on "what does this change touch?" before the map.
// With a comparison loaded it answers in one screen; without one it offers the one step that loads it.
(() => {
  const G = window.KEEL, K = window.keel;
  if (!G || !K) return;
  const {byId, state, select, goTab, applyView} = K;
  const $ = (s, root = document) => root.querySelector(s);
  const esc = v => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const d = G.diff, im = d?.impact;
  const name = G.meta?.name || 'this project';
  const skipKey = 'keel.changeHome.skip.' + name;

  // ---------------------------------------------------------------- what the change touches
  const nodeName = id => { const n = byId.get(id); return n ? n.name : String(id).split(/[:#]/).pop(); };
  const changed = new Set(d?.changed || []), touched = new Set([...(d?.changed || []), ...(d?.impacted || [])]);
  const tableIds = new Map([...byId.values()].filter(n => n.k === 'table').map(n => [n.name, n.id]));

  function journeys() {
    const watched = G.architecture?.journeys || [];
    const hit = watched.filter(j => j.id && (touched.has(j.id) || Object.values(j.paths || {}).some(path => path.some(id => changed.has(id)))));
    if (watched.length) return {kind: 'journey', items: hit.map(j => ({id: j.id, label: j.name, note: j.endpoint})), watched: watched.length};
    // No watch list: fall back to the API requests and screens the change goes through.
    const doors = [...touched].map(id => byId.get(id)).filter(n => n && (n.k === 'endpoint' || n.k === 'page') && n.change !== 'removed');
    doors.sort((a, b) => (a.k === 'endpoint' ? 0 : 1) - (b.k === 'endpoint' ? 0 : 1) || (changed.has(b.id) ? 1 : 0) - (changed.has(a.id) ? 1 : 0));
    const where = n => (n.file || '').split('/').filter(x => !/^(apps|packages|src|pages|app|modules|index\.\w+|page\.\w+)$/.test(x)).slice(-2).join('/').replace(/\.[jt]sx?$/, '');
    return {kind: 'door', items: doors.map(n => ({id: n.id, label: n.k !== 'page' || n.name === n.route ? nodeName(n.id) : `${nodeName(n.id)} · ${n.route || where(n)}`, note: changed.has(n.id) ? 'edited' : n.k === 'page' ? 'screen' : 'API'}))};
  }

  function facts() {
    const j = journeys();
    const data = im?.data || {tables: {added: [], modified: [], removed: []}, writes: [], reads: []};
    const shape = [...data.tables.added.map(t => [t, 'new table']), ...data.tables.modified.map(t => [t, 'shape changed']), ...data.tables.removed.map(t => [t, 'removed'])];
    const contracts = G.architecture?.changes?.checks || [];
    for (const c of contracts) if (c.kind === 'Table' && !shape.some(x => x[0] === c.name)) shape.push([c.name, c.title.toLowerCase()]);
    const seen = new Set(shape.map(s => s[0]));
    const tables = [...shape, ...data.writes.filter(t => !seen.has(t)).map(t => [t, 'written']), ...data.reads.filter(t => !seen.has(t) && !data.writes.includes(t)).map(t => [t, 'read'])];
    const t = im?.tests || {untested: [], untestedCount: 0, code: 0, rerun: 0};
    const s = im?.security || {new: [], authRemoved: []}, p = im?.performance || {new: [], slower: []}, r = im?.reliability || {new: [], missing: []};
    const issues = [
      ...s.authRemoved.map(x => ({level: 'high', text: `Sign-in check removed from ${nodeName(x.id)}`, id: x.id})),
      ...r.missing.map(id => ({level: 'high', text: `Calls ${nodeName(id)}, which no server route answers`, id})),
      ...contracts.map(c => ({level: c.level === 'breaking' ? 'high' : 'medium', text: `${c.level === 'breaking' ? 'Breaking' : 'Risky'}: ${c.title}`, resource: c.resource})),
      ...[...s.new, ...r.new, ...p.new].sort((a, b) => (b.severity === 'high') - (a.severity === 'high')).map(f => ({level: f.severity, text: f.title, fid: f.id})),
      ...p.slower.slice(0, 3).map(x => ({level: 'medium', text: `${nodeName(x.id)} does more database or outside work`, id: x.id})),
    ];
    return {journeys: j, tables, tests: t, issues};
  }

  // ---------------------------------------------------------------- rendering
  const root = document.createElement('section');
  root.id = 'changeHome';
  root.setAttribute('aria-label', 'What this change touches');
  root.hidden = true;
  document.body.append(root);

  const item = (x, extra = '') => `<li><button class="ch-item" ${x.id ? `data-node="${esc(x.id)}"` : ''}${x.table ? ` data-table="${esc(x.table)}"` : ''}${x.fid ? ` data-fid="${esc(x.fid)}"` : ''}${x.resource ? ` data-res="${esc(x.resource)}"` : ''}>
      <span>${esc(x.label ?? x.text)}</span>${x.note ? `<small>${esc(x.note)}</small>` : ''}${extra}</button></li>`;
  const more = (n, shown) => n > shown ? `<li class="ch-more">and ${n - shown} more in the full review</li>` : '';

  function card(key, title, count, tone, sentence, list, empty) {
    return `<article class="ch-card ${tone}" data-card="${key}">
      <header><h3>${title}</h3><b>${count}</b></header>
      <p>${sentence}</p>
      ${list ? `<ul>${list}</ul>` : `<p class="ch-empty">${empty}</p>`}
    </article>`;
  }

  function withChange() {
    const f = facts(), risk = im?.risk || {level: 'low', why: []};
    const m = d.merge;
    const testsEdited = [...changed].filter(id => byId.get(id)?.k === 'test').length;
    const title = m ? `${m.pr ? '#' + esc(m.pr) + ' · ' : ''}${esc(m.title || m.branch || 'Merge')}` : `${esc(d.base)} → ${esc(d.head || 'working tree')}`;
    const verdict = {high: 'Needs a careful review', medium: 'Review before merging', low: 'Looks safe to merge'}[risk.level];
    const reasons = risk.why.length ? risk.why.slice(0, 3).map(w => w[0].toUpperCase() + w.slice(1)).join('. ') + '.' : 'Nothing risky found in the mapped code.';

    const J = f.journeys, jn = J.items.length;
    const jCard = card('journeys', J.kind === 'journey' ? 'Customer actions' : 'Requests and screens', jn, jn ? 'warn' : 'ok',
      J.kind === 'journey' ? (jn ? `${plural(jn, 'watched action')} of ${J.watched} go through this change.` : `None of the ${J.watched} watched actions go through it.`)
        : (jn ? `Users reach this change through ${plural(jn, 'entry point')}.` : 'Keel found no API request or screen that reaches it.'),
      jn ? J.items.slice(0, 6).map(x => item(x)).join('') + more(jn, 6) : '', J.kind === 'journey' ? 'Unaffected.' : 'Internal code only.');

    const tn = f.tables.length, risky = f.tables.filter(t => t[1] !== 'read' && t[1] !== 'written').length;
    const dCard = card('data', 'Data', tn, risky ? 'bad' : tn ? 'warn' : 'ok',
      tn ? `${risky ? plural(risky, 'table') + ' change shape. ' : ''}${plural(f.tables.filter(t => t[1] === 'written').length, 'table')} written by the changed code.` : 'The changed code reads and writes no mapped table.',
      tn ? f.tables.slice(0, 6).map(([t, why]) => item({label: t, note: why, table: t, id: tableIds.get(t)})).join('') + more(tn, 6) : '', 'No table touched.');

    const T = f.tests, un = T.untestedCount;
    const tCard = card('tests', 'Untested code', un, un ? (T.code && un / T.code > .5 ? 'bad' : 'warn') : 'ok',
      T.code ? `${un} of ${plural(T.code, 'changed part')} have no test. ${T.rerun ? plural(T.rerun, 'test') + ' to rerun.' : 'No test to rerun.'}` : 'No mapped code changed.',
      un ? T.untested.slice(0, 6).map(id => item({id, label: nodeName(id), note: byId.get(id)?.file?.split('/').slice(-2).join('/')})).join('') + more(un, 6) : '', 'Every changed part has a test.');

    const I = f.issues, high = I.filter(x => x.level === 'high').length;
    const iCard = card('issues', 'New problems', I.length, high ? 'bad' : I.length ? 'warn' : 'ok',
      I.length ? `${high ? plural(high, 'serious problem') + ' came in with it. ' : ''}Found by comparing with ${esc(d.base)}.` : `Nothing new compared with ${esc(d.base)}.`,
      I.length ? I.slice(0, 6).map(x => item({...x, label: x.text, note: x.level})).join('') + more(I.length, 6) : '', 'No new issue, slower request or missing route.');

    return `<div class="ch-wrap">
      <div class="ch-kicker">Change review · ${esc(name)}</div>
      <h1 class="ch-title">${title}</h1>
      ${m ? `<div class="ch-meta">${esc(m.author || '')}${m.files ? ' · ' + plural(m.files, 'file') : ''}${m.added != null ? ` · <i class="plus">+${m.added}</i> <i class="minus">−${m.removed}</i>` : ''}</div>` : ''}
      <div class="ch-verdict ${risk.level}">
        <span class="ch-level">${{high: 'High risk', medium: 'Medium risk', low: 'Low risk'}[risk.level]}</span>
        <div><b>${verdict}</b><p>${esc(reasons)}</p></div>
      </div>
      <div class="ch-grid">${jCard}${dCard}${tCard}${iCard}</div>
      <div class="ch-actions">
        <button class="primary" data-act="map">See only this change on the map</button>
        <button data-act="review">Open the full review</button>
        <button data-act="copy">Copy as PR comment</button>
        <button class="quiet" data-act="close">Open the whole map</button>
        <span class="ch-status" role="status"></span>
      </div>
      <p class="ch-foot">Counted from the code, not measured. ${plural(f.tests.code, 'part')} of the code changed${testsEdited ? `, plus ${plural(testsEdited, 'test')}` : ''}; ${plural(d.impacted.length, 'more part')} use the changed code.</p>
    </div>`;
  }

  function withoutChange() {
    const saved = (G.reviews || []).length, live = !!state.refs;
    const nodes = G.nodes || [];
    const stages = [
      ['Screens', 'page', '#75b6ff'], ['APIs', 'endpoint', '#5edac4'],
      ['Tables', 'table', '#efb777'], ['Tests', 'test', '#b6a1ff']
    ];
    const levels = stages.map(([label,kind,color],i) => {
      const count = nodes.filter(n=>n.kind===kind).length;
      return `<g transform="translate(0 ${i*39})" stroke="${color}">
        <path d="M14 60 113 16 212 60 113 104Z" fill="var(--surface-1)"/>
        <path d="M14 60 113 16 212 60 113 104Z" fill="currentColor" style="color:${color}" fill-opacity=".13"/>
        <path d="M40 72 138 28M88 93 188 49M89 27 188 71" opacity=".35"/>
        <path d="M212 60H241" stroke-dasharray="3 3"/><circle cx="212" cy="60" r="3" fill="${color}"/>
        <text x="252" y="65" stroke="none" fill="var(--text)">${label}</text>
        <text x="375" y="65" stroke="none" text-anchor="end" fill="var(--text)">${count.toLocaleString()}</text>
      </g>`;
    }).join('');
    return `<div class="ch-wrap ch-start">
      <section class="ch-overview">
        <div>
          <div class="ch-kicker">${esc(G.meta?.branch || 'Repository overview')}</div>
          <h1 class="ch-title">${esc(name)}</h1>
          <p class="ch-lead">${nodes.length.toLocaleString()} mapped units · ${(G.edges||[]).length.toLocaleString()} connections</p>
          <div class="ch-actions"><button class="primary" data-act="launch" data-mode="map">Explore map</button>
          <button data-act="launch" data-mode="3d">View in 3D</button></div>
        </div>
        <svg viewBox="0 0 398 232" role="img" aria-label="Mapped counts by type"><title>Mapped counts by type</title>${levels}</svg>
      </section>
      <div class="ch-choices">
        <section class="ch-steps">
          <h2>Review a change</h2>
          <p class="ch-hint">Compare against the branch you ship from to find affected features, new issues and tests to rerun.</p>
          ${saved || live ? `<button class="primary" data-act="review">${live ? 'Compare branches' : `Open ${plural(saved, 'saved comparison')}`}</button>` : ''}
          <div class="ch-cmd"><small>Run in your project folder with your production branch</small><code>keel analyze . --base main --serve</code><button data-act="copycmd">Copy</button></div>
          <span class="ch-status" role="status"></span>
        </section>
        <section class="ch-shortcuts"><h2>Investigate</h2>
          ${[['issues','Review issues','See impact and suggested fixes'],['tests','Check coverage','Find tests and gaps'],['system','Simulate traffic','Explore load and failures']].filter(([id])=>id==='system'||$('#tabs [data-tab="'+id+'"]')).map(([id,label,hint])=>`<button data-act="launch" data-mode="${id}">${label}<small>${hint}</small></button>`).join('')}
        </section>
      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- PR comment
  function markdown() {
    const f = facts(), risk = im?.risk || {level: 'low', why: []};
    const list = (arr, fmt) => arr.slice(0, 8).map(x => `- ${fmt(x)}`).join('\n') + (arr.length > 8 ? `\n- and ${arr.length - 8} more` : '');
    const lines = [`### Keel: ${{high: 'high', medium: 'medium', low: 'low'}[risk.level]} risk`, '', risk.why.length ? risk.why.map(w => `- ${w}`).join('\n') : '- Nothing risky found in the mapped code.', ''];
    const J = f.journeys;
    if (J.items.length) lines.push(`**${J.kind === 'journey' ? 'Customer actions' : 'Requests and screens'} affected (${J.items.length})**`, list(J.items, x => `\`${x.label}\``), '');
    if (f.tables.length) lines.push(`**Data (${f.tables.length})**`, list(f.tables, ([t, why]) => `\`${t}\`: ${why}`), '');
    if (f.tests.untestedCount) lines.push(`**Untested code (${f.tests.untestedCount} of ${f.tests.code})**`, list(f.tests.untested, id => `\`${nodeName(id)}\``), '');
    if (f.issues.length) lines.push(`**New problems (${f.issues.length})**`, list(f.issues, x => `${x.level}: ${x.text}`), '');
    lines.push(`<sub>Compared with \`${d.base}\`. Counted from the code, not measured.</sub>`);
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- open, close, actions
  const btn = document.createElement('button');
  btn.textContent = 'Change';
  btn.id = 'changeBtn';
  btn.title = 'What this change touches';
  function open() {
    root.innerHTML = d ? withChange() : withoutChange();
    root.hidden = false;
    document.body.classList.add('changeOpen');
    if (state.view === '3d') K.graph.pauseAnimation();
    root.scrollTop = 0;
  }
  function close() {
    if (root.hidden) return;
    root.hidden = true;
    document.body.classList.remove('changeOpen');
    document.dispatchEvent(new Event('keel:uncover'));
  }
  btn.onclick = () => (root.hidden ? open() : close());
  const spaces = $('#top .spaces');
  if (spaces) spaces.prepend(btn);
  for (const b of spaces?.querySelectorAll('button:not(#changeBtn)') || []) b.addEventListener('click', close);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !root.hidden && !document.querySelector('dialog[open]')) close(); });

  const say = text => { const s = $('.ch-status', root); if (s) s.textContent = text; };
  const copy = (text, done) => navigator.clipboard?.writeText(text).then(() => say(done), () => say('Copy failed: select and copy by hand.'));
  root.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'launch') {
      const mode = e.target.closest('[data-mode]').dataset.mode;
      close();
      localStorage.setItem(skipKey, '1');
      applyView(['3d','system'].includes(mode) ? mode : 'map');
      if (mode === 'tests' || mode === 'issues') {
        document.body.classList.remove('fold');
        goTab(mode);
      }
      return;
    }
    if (act === 'close') { close(); if (!d) localStorage.setItem(skipKey, '1'); return; }
    if (act === 'copy') return copy(markdown(), 'Copied. Paste it into the pull request.');
    if (act === 'copycmd') return copy('keel analyze . --base main --serve', 'Copied.');
    if (act === 'review') { close(); if (state.view === 'system') applyView('map'); goTab('impact'); return; }
    if (act === 'map') {
      close(); goTab('impact');
      requestAnimationFrame(() => { if (!state.prOnly) $('#list [data-pronly]')?.click(); });
      return;
    }
    const it = e.target.closest('.ch-item');
    if (!it) return;
    if (it.dataset.res) { window.keelArchitecture?.(it.dataset.res); return; }
    if (it.dataset.table && !it.dataset.node && G.architecture) { window.keelArchitecture?.(); return; }
    if (it.dataset.fid) { const f = (G.findings || []).find(x => x.id === it.dataset.fid); if (f) { close(); K.showIssue?.(f); } return; }
    if (it.dataset.node && byId.has(it.dataset.node)) { close(); if (state.view === 'system') applyView('map'); select(it.dataset.node, {fly: true}); }
  });

  // Open first when there is a change to explain, or once per project when there is none.
  const params = new URLSearchParams(location.search);
  const deepLink = location.hash || ['view','walk','simulate'].some(k=>params.has(k)) || params.has('tab') || params.has('architecture') || params.has('n') || params.has('focus');
  const example = G.meta?.example;
  if (!deepLink && (d || (!example && !localStorage.getItem(skipKey)))) open();
  window.keelChange = {open, close, markdown};
})();
