"""REPORT.md: the map as Markdown, ready for a pull-request comment. One function per section."""

from __future__ import annotations

import collections

CATEGORY_ORDER = ("security", "performance", "readability")


def _cap(xs: list, k: int = 20) -> list:
    return xs[:k] + ([f"…and {len(xs) - k} more"] if len(xs) > k else [])


def _pct(a: dict) -> str:
    return f"{a['covered']}/{a['total']} ({round(100 * a['covered'] / a['total']) if a['total'] else 0}%)"


def header(g: dict, by_id: dict) -> list:
    k = collections.Counter(n["kind"] for n in g["nodes"])
    return [
        f"## keel · {g['meta']['name']}",
        "",
        f"{k['page']} screens · {k['component']} components · {k['endpoint']} endpoints · "
        f"{k['handler'] + k['function'] + k['service']} backend functions · {k['table']} tables · {len(g['edges'])} links",
        "",
        *[line for n in g.get("notices", []) for line in (f"> **Partial map:** {n}", "")],
    ]


def change_impact(g: dict, by_id: dict) -> list:
    d = g.get("diff")
    if not d:
        return []
    ch = [by_id[x] for x in d["changed"]]
    near = ch + [by_id[x] for x in d["impacted"]]
    eps = sorted({n["name"] for n in near if n["kind"] == "endpoint"})
    pages = sorted({f"{n['name']} ({n.get('app')})" for n in near if n["kind"] == "page"})
    tables = sorted({e["target"].removeprefix("table:") for e in g["edges"] if e["source"] in d["changed"] and e["target"].startswith("table:")})
    out = [
        f"### Change impact: `{d['base']}` → `{d['head']}`",
        "",
        f"**{len(ch)}** units changed → **{len(eps)}** endpoints and **{len(pages)}** screens in the blast radius.",
        "",
        "**Where the blast radius comes from**",
        "",
        "| change | unit | file | endpoints upstream | screens upstream |",
        "|---|---|---|---:|---:|",
    ]
    for c in sorted((c for c in ch if c["kind"] != "endpoint"), key=lambda c: -d["radius"].get(c["id"], {}).get("endpoints", 0))[:15]:
        r = d["radius"].get(c["id"], {})
        out.append(f"| {c.get('change')} | `{c['name']}` | {c.get('file')}:{c.get('line')} | {r.get('endpoints', 0)} | {r.get('screens', 0)} |")
    out.append("")
    added = [n["name"] for n in ch if n["kind"] == "endpoint" and n.get("change") == "added"]
    gone = [n["name"] for n in ch if n["kind"] == "endpoint" and n.get("change") == "removed"]
    for title, xs in (("New endpoints", added), ("Removed endpoints (check no client still calls them)", gone), ("Tables read or written by changed code", tables)):
        if xs:
            out += [f"**{title}**", "", *[f"- `{x}`" for x in xs], ""]
    for title, xs, code in (("Screens affected", pages, False), ("Endpoints affected", eps, True)):
        if xs:
            out += [f"<details><summary>{title}</summary>", "", *[f"- `{x}`" if code else f"- {x}" for x in _cap(xs, 60)], "", "</details>", ""]
    out += ["**Changed**", "", *[f"- {n.get('change')}: `{n['name']}` ({n.get('file')}:{n.get('line')})" for n in ch[:40]], ""]
    return out


def plain_words(g: dict, by_id: dict) -> list:
    out = ["### In plain words", ""] if g.get("brief") else []
    for b in g.get("brief", []):
        out += [f"**{b['title']}.** {b['summary']}", "", *[f"- {p}" for p in b["points"]], ""]
    return out


def issues(g: dict, by_id: dict) -> list:
    fs = g.get("findings") or []
    if not fs:
        return []
    out = ["### Issues", ""]
    cats = [*CATEGORY_ORDER, *sorted({f["category"] for f in fs} - set(CATEGORY_ORDER))]
    for cat in cats:
        items = [f for f in fs if f["category"] == cat]
        if items:
            out += [f"**{cat.replace('-', ' ').title()}** ({len(items)})", "", "| severity | issue | where |", "|---|---|---|"]
            out += [f"| {f['severity']} | {f['title']} | {f['file']}:{f['line']} |" for f in items[:20]]
            out.append("")
    return out


def test_coverage(g: dict, by_id: dict) -> list:
    c = g.get("coverage")
    if not c:
        return []
    out = [
        "### Test coverage" + (" (measured + static reach)" if c["measured"] else " (static reach: which units a test runs through)"),
        "",
        f"- **{c['tests']}** tests",
        f"- API endpoints reached by a test: **{_pct(c['endpoints'])}**",
        f"- Backend units reached: **{_pct(c['backend'])}**",
        f"- Tables touched by tests: **{_pct(c['tables'])}**",
        f"- Frontend units reached: **{_pct(c['frontend'])}**" + ("" if c["frontendTests"] else " (no web/mobile tests found)"),
        "",
    ]
    if c["untestedEndpoints"]:
        out += ["**Untested endpoints, riskiest first**", "", "| endpoint | writes | outside services | used by |", "|---|---|---|---|"]
        for r in c["untestedEndpoints"][:25]:
            out.append(f"| `{by_id[r['id']]['name']}` | {', '.join(r['writes']) or '-'} | {', '.join(r['external']) or '-'} | {', '.join(r['screens'][:3]) or '-'} |")
        out.append("")
    if c["thinEndpoints"]:
        out += [f"**Covered by a single test** ({len(c['thinEndpoints'])}): " + ", ".join(f"`{by_id[x]['name']}`" for x in c["thinEndpoints"][:15]), ""]
    return out


def wiring(g: dict, by_id: dict) -> list:
    out = []
    if skipped := g.get("skippedFiles"):
        from collections import Counter

        counts = Counter(x["reason"] for x in skipped)
        out += [f"Skipped {len(skipped)} files (" + ", ".join(f"{k}: {v}" for k, v in counts.items()) + "). See graph.json.", ""]
    c = g.get("callers") or {}
    if c.get("endpoints") and c.get("reasons"):
        rate = round(100 * c["linked"] / c["endpoints"])
        out += [f"### Front-end link rate: {c['linked']} of {c['endpoints']} endpoints ({rate}%)", "", "Why the others have no front-end caller:", ""]
        out += [f"- {r['count']}: {r['label']}" for r in sorted(c["reasons"].values(), key=lambda r: -r["count"])]
        if c.get("unresolvedCalls"):
            out += [f"- Front-end calls whose URL keel could not work out: {c['unresolvedCalls']} (some of the endpoints above may be theirs)"]
        out += [""]
    missing = g.get("issues", {}).get("missingEndpoints", [])
    if missing:
        out += ["### Frontend calls with no matching backend endpoint", "", *[f"- `{by_id[x]['name']}`" for x in missing], ""]
    if g.get("parseErrors"):
        out += ["### Files that do not parse", "", *[f"- {e['file']}:{e['line']}: {e['message']}" for e in g["parseErrors"]], ""]
    return out


def contract_changes(g, by_id):
    ch = (g.get("architecture") or {}).get("changes")
    if not ch:
        return []
    c = ch["counts"]
    out = [f"### Contract and schema changes: `{ch['base']}` → `{ch['head']}`", "",
           f"**{c['breaking']}** breaking · **{c['risky']}** risky · {c['added']} added, {c['removed']} removed and {c['changed']} changed contracts, tables and channels", ""]
    for level, title in (("breaking", "Breaking"), ("risky", "Risky")):
        checks = [x for x in ch["checks"] if x["level"] == level]
        if not checks:
            continue
        out += [f"**{title}**", ""]
        for x in checks[:40]:
            where = f" ({x['file']}{':' + str(x['line']) if x.get('line') else ''})" if x.get("file") else ""
            used = ", ".join(f"`{u['name']}`" + (f" {u['file']}:{u['line']}" if u.get("file") else "") for u in x["consumers"][:5])
            out.append(f"- **{x['title']}** · {x['detail']}{where}")
            if used:
                out.append(f"  - Used by {used}" + (f" · and {len(x['consumers']) - 5} more" if len(x["consumers"]) > 5 else ""))
            if x["tests"]:
                out.append("  - Tests to run: " + ", ".join(f"`{t}`" for t in x["tests"][:8]))
        out.append("")
    if ch["checks"]:
        out += ["Consumers and tests come from the mapped repositories. Clients, services and scripts outside them are not visible here.", ""]
    rows = [r for r in ch["resources"] if r["change"] != "changed" or any(r["fields"].values())]
    if rows:
        out += ["<details><summary>Every contract, table and channel that changed</summary>", ""]
        for r in rows[:120]:
            parts = [f"+{k}" for k in r["fields"]["added"]] + [f"−{k}" for k in r["fields"]["removed"]] + [f"~{k}" for k in r["fields"]["changed"]]
            out.append(f"- {r['change']}: {r['kind']} `{r['name']}`" + (" · " + ", ".join(parts[:12]) if parts else ""))
        out += ["", "</details>", ""]
    return out


def architecture(g, by_id):
    if "architecture" not in g:
        return []
    data = g["architecture"]
    counts = collections.Counter(item["kind"] for item in data["resources"])
    links = collections.Counter(item["kind"] for item in data["links"])
    out = ["### Architecture", "", *(f"- {k} · {v}" for k, v in sorted(counts.items())),
           "", "Relationships", "", *(f"- {k} · {v}" for k, v in sorted(links.items())), ""]
    findings = data.get("findings", [])
    if findings:
        out += [f"#### Architecture findings · {len(findings)}", "",
                "Candidates from source files and supplied exports. Hide one that is not a problem by adding its id to "
                "`architecture.ignore` in keel.json.", ""]
        for f in findings:
            where = f" ({f['file']}{':' + str(f['line']) if f.get('line') else ''})" if f.get("file") else ""
            out.append(f"- **{f['title']}** · {f['detail']}{where} · `{f['id']}`")
        out.append("")
    fixes = data.get("corrections") or {}
    if any(fixes.get(k) for k in ("confirmed", "ignored", "hidden", "unmatched")):
        out += [f"Team corrections · {fixes['confirmed']} confirmed, {fixes['ignored']} ignored, {fixes['hidden']} findings hidden", ""]
        out += [f"- Not matched: {x}" for x in fixes.get("unmatched", [])]
        if fixes.get("unmatched"):
            out.append("")
    return out + [f"Skipped or partially parsed files · {len(data['warnings'])}. Open Architecture for evidence.", ""]


SECTIONS = (header, contract_changes, architecture, change_impact, plain_words, issues, test_coverage, wiring)


def render(g: dict) -> str:
    by_id = {n["id"]: n for n in g["nodes"]}
    return "\n".join(line for section in SECTIONS for line in section(g, by_id))
