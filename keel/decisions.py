"""Review the same watched actions on each side of a change."""
from . import journeys


def review(g, previous):
    diff = g.get("diff") or {}
    touched = set(diff.get("changed", [])) | set(diff.get("impacted", []))
    nodes = {n["id"]: n for n in g["nodes"]}
    current = g["architecture"]
    prior = journeys.summarize(dict(previous, config=g["config"], meta=g.get("meta", {})))
    rows = []
    for old, new in zip(prior, current["journeys"], strict=True):
        ids = {old.get("id"), new.get("id")} - {None}
        before, after = set(old.get("tables", [])), set(new.get("tables", []))
        if not ids & touched and before == after and old["matches"] == new["matches"]:
            continue
        node = nodes.get(new.get("id"), {})
        tests = [nodes[t]["name"] for t in node.get("testedBy", []) if t in nodes and nodes[t].get("change") != "removed"]
        state = "Matched" if new.get("id") else "Ambiguous" if new["matches"] else "Route missing"
        rows.append(dict(name=new["name"], endpoint=new["endpoint"], id=new.get("id"), state=state,
                         before=sorted(before), after=sorted(after), tests=sorted(set(tests))))
    old_findings = {f["id"] for f in previous["architecture"]["findings"]}
    added = [f["id"] for f in current["findings"] if f["id"] not in old_findings]
    fixed = sorted(old_findings - {f["id"] for f in current["findings"]})
    return dict(journeys=rows, introduced=added, cleared=fixed)
