// The action board edits an in-memory draft. Sharing always requires an explicit export.
function actionBoard(g, findings, esc, refresh) {
  const draft = {...g.actions};
  const current = new Set(findings.map(f => f.fingerprint));
  const stages = ["Open", "In progress", "Review"];
  const prefKey="keel.cards."+g.meta.name;
  const hidden=new Set(JSON.parse(localStorage.getItem(prefKey)||"[]"));
  let category = "", owner = "", stage = "", limit = 40;
  const person = f => draft[f.fingerprint]?.owner || f.owner || "Unassigned";
  const status = f => draft[f.fingerprint]?.state || stages[0];
  const options = (items, value) => items.map(x =>
    `<option ${x===value?"selected":""}>${esc(x)}</option>`).join("");
  const filter = (name, items, value) =>
    `<select aria-label="${name}" data-filter="${name}"><option value="">All ${name}</option>${options(items,value)}</select>`;

  function render(query) {
    const endpoints = g.nodes.filter(n => n.kind === "endpoint" && n.change !== "removed");
    const routes = g.runtime?.routes || [];
    const total = routes.reduce((a,r)=>a+r.count,0);
    const failed = routes.reduce((a,r)=>a+r.failed,0);
    const checked = endpoints.filter(n=>n.tests).length;
    const score = (title, good, count, target) => hidden.has(target) ? "" :
      `<button data-goto="${target}" ${count?"":"disabled"}>${title}<strong>${count?Math.round(100*good/count)+"%":"—"}</strong><small>${count?good+" / "+count:"No data"}</small></button>`;
    const categories = [...new Set(["security","performance","readability",...findings.map(f=>f.category)])];
    const owners = [...new Set(findings.map(person))].sort();
    const selected = findings.filter(f => (!category || f.category===category) &&
      (!owner || person(f)===owner) && (!stage || stage===status(f)) &&
      [f.title,f.file,f.severity,person(f)].join(" ").toLowerCase().includes(query));
    const rank={high:0,medium:1,low:2};
    selected.sort((a,b)=>rank[a.severity]-rank[b.severity]);
    const distribution=["high","medium","low"].map(sev=>[sev,selected.filter(f=>f.severity===sev).length]);
    const absent = Object.entries(draft).filter(([key])=>!current.has(key));
    const units = g.nodes.filter(n=>n.file && n.kind!=="test" && n.change!=="removed");
    const ids = new Set(units.map(n=>n.id));
    const cards=[["tests","Test reach"],["evidence","Runtime reliability"],...categories.map(c=>[c,c])];
    return `<section class="work"><b>Engineering health</b>
      <details class="chooseCards"><summary>Customize cards</summary>
        ${cards.map(([k,title])=>`<label><input type="checkbox" data-card="${esc(k)}" ${hidden.has(k)?"":"checked"}>${esc(title)}</label>`).join("")}
      </details>
      <div class="workgrid">${score("APIs reached by tests",checked,endpoints.length,"tests")}
      ${score("Calls without errors",total-failed,total,"evidence")}</div>
      <small>Share of mapped units without a product finding. Select a category to filter.</small>
      <div class="workgrid">${categories.filter(c=>!hidden.has(c)).map(c=>{
        const affected = new Set(findings.filter(f=>f.category===c).map(f=>f.cause||f.node).filter(id=>ids.has(id)));
        return `<button data-category-work="${esc(c)}" class="${category===c?"on":""}">${esc(c)}<strong>${ids.size?Math.round(100*(1-affected.size/ids.size))+"%":"—"}</strong><small>${affected.size} of ${ids.size} flagged</small></button>`;
      }).join("")}</div>
      <b>Action centre · ${selected.length}</b>
      <div class="distribution">${distribution.map(([sev,count])=>`<div class="${sev}"><span>${count} ${sev}</span><meter aria-label="${sev}" min="0" max="${selected.length||1}" value="${count}"></meter></div>`).join("")}</div>
      ${selected.length?"":'<small>No matching work. Clear the owner, status or category filter to see more.</small>'}
      <div class="workgrid">${filter("owners",owners,owner)}${filter("states",stages,stage)}</div>
      <button data-export>Download keel-actions.json · ${Object.keys(draft).length}</button>
      <small>Drafts last until reload. Save this file at the project root and rerun Keel to share assignments. Review means the fix needs checking.</small>
      ${absent.length?`<details><summary>${absent.length} absent from this scan · check manually</summary>${absent.map(([key,a])=>`<p>${esc(a.rule)} · ${esc(a.owner)} <button data-archive="${key}">Archive after verification</button></p>`).join("")}</details>`:""}
      ${selected.slice(0,limit).map(f=>`<article data-key="${f.fingerprint}">
        <button class="${esc(f.severity)}" data-fid="${esc(f.id)}"><b>${esc(f.severity)} · ${esc(f.title)}</b><small>${esc(f.file)} · line ${esc(f.line)}</small></button>
        <div class="workgrid"><input aria-label="Assign owner" placeholder="Team or name" maxlength="80" value="${esc(person(f)==="Unassigned"?"":person(f))}">
        <select aria-label="Work state">${options(stages,status(f))}</select></div></article>`).join("")}
      ${selected.length>limit?"<button data-more>Show more</button>":""}</section>`;
  }
  const list = document.querySelector("#list");
  list.addEventListener("change", e=>{
    const t = e.target;
    if (!t.closest(".work")) return;
    if(t.dataset.card){
      const id=t.dataset.card;
      if(t.checked)hidden.delete(id);else hidden.add(id);
      if(category===id)category="";
      localStorage.setItem(prefKey,JSON.stringify([...hidden]));
      refresh();
      const details=list.querySelector(".chooseCards");
      if(details){details.open=true;[...details.querySelectorAll("input")].find(x=>x.dataset.card===id)?.focus()}
      return;
    }
    const key = t.closest("article")?.dataset.key;
    if (key) {
      const f = findings.find(f=>f.fingerprint===key);
      if (t.tagName==="INPUT" && t.value.includes("@")) {
        t.value=person(f); alert("Use a name without an email address."); return;
      }
      draft[key]={owner:t.tagName==="INPUT"?t.value.trim():draft[key]?.owner||"",
        state:t.tagName==="SELECT"?t.value:status(f), rule:f.rule};
      if (t.tagName==="INPUT") {
        const select=list.querySelector('[data-filter="owners"]');
        select.innerHTML='<option value="">All owners</option>'+options([...new Set(findings.map(person))].sort(),owner);
        list.querySelector("[data-export]").textContent="Download keel-actions.json · "+Object.keys(draft).length;
        return;
      }
    } else if (t.dataset.filter==="owners") owner=t.value;
    else stage=t.value;
    limit=40; refresh();
  });
  list.addEventListener("click", e=>{
    const t=e.target.closest(".work button");
    if (!t) return;
    const d=t.dataset;
    if ("categoryWork" in d) category=category===d.categoryWork?"":d.categoryWork;
    else if ("more" in d) limit+=40;
    else if ("archive" in d) delete draft[d.archive];
    else if ("export" in d) {
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([JSON.stringify(draft,null,2)],{type:"application/json"}));
      a.download="keel-actions.json"; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      return;
    } else return;
    refresh();
  });
  return render;
}

// Only interpolate between observations for the same route and unchanged profile.
function calibrated(points, rps) {
  if (!points?.length || rps < points[0].rps) return null;
  const index = points.findIndex(x => x.rps >= rps);
  if (index < 0) return null;
  const b = points[index];
  if (b.rps === rps) return {...b, source:"Measured"};
  const a = points[index-1], weight = (rps-a.rps)/(b.rps-a.rps);
  return {p95:a.p95+weight*(b.p95-a.p95),fail:a.fail+weight*(b.fail-a.fail),source:"Interpolated"};
}
if (typeof module !== "undefined") module.exports = {calibrated};
