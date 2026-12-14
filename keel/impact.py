"""What one change (a branch or a merge) does to the system: security, performance, reliability, API, data, tests.

Computed from the two maps of a comparison, so it reads the code the change touches and every request that runs
it. Everything here is a static estimate: prompts for review, not measurements.
"""

from __future__ import annotations

from .graph import adjacency, reach

# Edges a request does not wait for, or that only exist in tests: they do not add to its cost
NOT_INLINE = ("tests", "enqueues", "runs")
SEVERITY = {"high": 3, "medium": 2, "low": 1}


def _short(f: dict) -> dict:
    return {k: f.get(k) for k in ("id", "rule", "title", "severity", "category", "node", "file", "line")}


def _cost(nodes: dict, down: dict, ids) -> dict:
    """Per entry point: database calls, key-value store calls and outside services that one request reaches."""
    out = {}
    for ep in ids:
        seen = reach([ep], down) | {ep}
        db = kv = 0
        ext = set()
        for x in seen:
            for kind, y in down.get(("io", x), ()):
                if kind == "external" or nodes.get(y, {}).get("kind") == "external":
                    ext.add(nodes.get(y, {}).get("name", y))
                elif nodes.get(y, {}).get("store"):
                    kv += 1
                else:
                    db += 1
        out[ep] = {"db": db, "kv": kv, "ext": sorted(ext)}
    return out


def _flow(graph: dict) -> tuple[dict, dict]:
    nodes, edges = graph["nodes"], graph["edges"]
    down, _ = adjacency([e for e in edges if e.get("change") != "removed"], skip=NOT_INLINE)
    for e in edges:  # reads, writes and outside calls, kept apart so they can be counted
        if e.get("change") != "removed" and (e["kind"] in ("reads", "writes", "external") or nodes.get(e["target"], {}).get("kind") == "external"):
            down.setdefault(("io", e["source"]), []).append((e["kind"], e["target"]))
    return nodes, down


def _guards(n: dict) -> set:
    return {str(g) for g in (n or {}).get("guards") or []}


def compute(cur: dict, before: dict, change: dict, found: list, old: list) -> dict:
    """The impact report stored as G.diff.impact. `found` / `old` are the findings after and before."""
    nodes = cur["nodes"]
    changed = set(change["changed"])
    touched = changed | set(change["impacted"])
    new_ids = set(change.get("newFindings") or [])
    new = [f for f in found if f["id"] in new_ids]
    in_change = [f for f in found if f["node"] in changed and f["id"] not in new_ids]

    def by(cat, items):
        return sorted((_short(f) for f in items if f.get("category") == cat), key=lambda f: -SEVERITY.get(f["severity"], 0))

    fixed = change.get("fixedFindings") or []

    # Security: new findings, sign-in checks taken off an endpoint, endpoints that are new, new outside services
    auth_removed = []
    for nid, n in nodes.items():
        b = before["nodes"].get(nid)
        if n.get("kind") == "endpoint" and b and n.get("change") != "removed":
            lost = _guards(b) - _guards(n)
            if lost:
                auth_removed.append({"id": nid, "name": n["name"], "removed": sorted(lost)})
    endpoints = {k: sorted(x for x in changed if nodes[x].get("kind") == "endpoint" and nodes[x].get("change") == k)
                 for k in ("added", "modified", "removed")}

    # Performance: every entry point the change reaches, its cost before and after
    entry = [x for x in touched if nodes[x].get("kind") in ("endpoint", "job") and nodes[x].get("change") != "removed"]
    now_nodes, now_down = _flow(cur)
    old_nodes, old_down = _flow(before)
    after_cost = _cost(now_nodes, now_down, entry)
    before_cost = _cost(old_nodes, old_down, [x for x in entry if x in before["nodes"]])
    slower = []
    for ep in entry:
        a, b = after_cost[ep], before_cost.get(ep, {"db": 0, "kv": 0, "ext": []})
        more_ext = sorted(set(a["ext"]) - set(b["ext"]))
        if a["db"] > b["db"] or a["kv"] > b["kv"] or more_ext:
            slower.append({"id": ep, "name": nodes[ep]["name"], "new": ep not in before["nodes"],
                           "db": [b["db"], a["db"]], "kv": [b["kv"], a["kv"]], "ext": more_ext})
    slower.sort(key=lambda s: -(s["db"][1] - s["db"][0] + 3 * len(s["ext"])))

    # Data: tables whose shape changed, and tables the changed code now reads or writes
    tables = {k: sorted(nodes[x]["name"] for x in changed if nodes[x].get("kind") == "table" and nodes[x].get("change") == k)
              for k in ("added", "modified", "removed")}
    writes = sorted({nodes[e["target"]]["name"] for e in cur["edges"]
                     if e["kind"] == "writes" and e["source"] in changed and e.get("change") != "removed" and e["target"] in nodes})
    reads = sorted({nodes[e["target"]]["name"] for e in cur["edges"]
                    if e["kind"] == "reads" and e["source"] in changed and e.get("change") != "removed" and e["target"] in nodes} - set(writes))
    new_services = sorted({nodes[e["target"]]["name"] for e in cur["edges"] if e.get("change") == "added"
                           and nodes.get(e["target"], {}).get("kind") == "external"})

    # Tests: changed code that no test runs
    code = [x for x in changed if nodes[x].get("kind") not in ("test", "table", "external", "missing_endpoint")
            and nodes[x].get("change") != "removed"]
    untested = sorted((x for x in code if not nodes[x].get("tests")), key=lambda x: (nodes[x].get("layer", 9), nodes[x]["name"]))
    rerun = sorted(x for x in touched if nodes[x].get("kind") == "test")

    report = {
        "security": {"new": by("security", new), "existing": by("security", in_change), "fixed": [f for f in fixed if f.get("category") == "security"],
                     "authRemoved": auth_removed, "newEndpoints": endpoints["added"], "newServices": new_services},
        "performance": {"new": by("performance", new), "existing": by("performance", in_change), "slower": slower[:50],
                        "reached": len(entry), "fixed": [f for f in fixed if f.get("category") == "performance"]},
        "reliability": {"new": by("reliability", new), "missing": change.get("newMissing") or [],
                        "fixed": [f for f in fixed if f.get("category") == "reliability"]},
        "api": {**endpoints, "screens": sorted(x for x in touched if nodes[x].get("kind") == "page")},
        "data": {"tables": tables, "writes": writes, "reads": reads},
        "tests": {"untested": untested[:100], "untestedCount": len(untested), "code": len(code), "rerun": len(rerun)},
        "quality": {"new": by("readability", new), "fixed": [f for f in fixed if f.get("category") == "readability"]},
    }
    report["risk"] = risk(report)
    return report


WIDE_REACH = 10  # entry points (API requests, jobs, screens): past this, a change deserves a careful look even if it is clean


def risk(r: dict) -> dict:
    """One word for the whole change, and the reasons behind it, worst first."""
    why = []
    sec, perf, rel, tests = r["security"], r["performance"], r["reliability"], r["tests"]
    high = [f for f in sec["new"] if f["severity"] == "high"]
    if r["security"]["authRemoved"]:
        why.append(("high", f"a sign-in check was taken off {len(sec['authRemoved'])} endpoint{'s' if len(sec['authRemoved']) > 1 else ''}"))
    if high:
        why.append(("high", f"{len(high)} new high security issue{'s' if len(high) > 1 else ''}"))
    if rel["missing"]:
        why.append(("high", f"calls {len(rel['missing'])} API address{'es' if len(rel['missing']) > 1 else ''} the server does not have"))
    if r["data"]["tables"]["removed"] or r["data"]["tables"]["modified"]:
        why.append(("medium", "changes the shape of database tables"))
    if r["api"]["removed"]:
        why.append(("medium", f"removes {len(r['api']['removed'])} endpoint{'s' if len(r['api']['removed']) > 1 else ''}"))
    if len(sec["new"]) > len(high):
        why.append(("medium", f"{len(sec['new']) - len(high)} new security issue{'s' if len(sec['new']) - len(high) > 1 else ''}"))
    if perf["new"] or perf["slower"]:
        n = len(perf["slower"])
        why.append(("medium", f"{n} request{'s' if n != 1 else ''} do more database or outside work" if n else "new performance issues"))
    if rel["new"]:
        why.append(("medium", f"{len(rel['new'])} new reliability issue{'s' if len(rel['new']) > 1 else ''}"))
    entries, screens = perf["reached"], len(r["api"]["screens"])
    if entries + screens >= WIDE_REACH:
        why.append(("medium", f"reaches {entries + screens} entry points ({entries} API requests or jobs, {screens} screens)"))
    if tests["code"] and tests["untestedCount"] / tests["code"] > 0.5:
        why.append(("medium", f"{tests['untestedCount']} of {tests['code']} changed parts have no test"))
    elif tests["untestedCount"]:
        why.append(("low", f"{tests['untestedCount']} changed part{'s' if tests['untestedCount'] > 1 else ''} without a test"))
    level = "high" if any(w[0] == "high" for w in why) else "medium" if any(w[0] == "medium" for w in why) else "low"
    return {"level": level, "why": [w[1] for w in why],
            "counts": {"security": len(sec["new"]) + len(sec["authRemoved"]), "performance": len(perf["new"]) + len(perf["slower"]),
                       "reliability": len(rel["new"]) + len(rel["missing"]), "untested": tests["untestedCount"]}}
