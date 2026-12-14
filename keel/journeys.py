"""Project business-facing evidence from the call graph without scoring risk or guessing revenue."""

from collections import defaultdict


def summarize(g):
    active = {n["id"]: n for n in g["nodes"] if n.get("change") != "removed"}
    endpoints = [n for n in active.values() if n["kind"] == "endpoint"]
    downstream = defaultdict(set)
    writes = defaultdict(set)
    for edge in g["edges"]:
        src, dst = edge["source"], edge["target"]
        if dst not in active or src not in active or edge.get("change") == "removed":
            continue
        if edge["kind"] in {"handles", "calls", "depends", "runs", "enqueues"}:
            downstream[src].add(dst)
        elif edge["kind"] == "writes" and active[dst]["kind"] == "table":
            writes[src].add(dst)

    def changes(start):
        pending, seen, found = [start], set(), set()
        while pending:
            current = pending.pop()
            if current in seen:
                continue
            seen.add(current)
            found.update(writes[current])
            pending.extend(downstream[current] - seen)
        return sorted(found)

    routes = []
    for item in g.get("config", {}).get("watch", []):
        if not isinstance(item, dict) or not item.get("endpoint"):
            continue
        target = item["endpoint"]
        hits = [n for n in endpoints if target in (n["id"], n["name"], n.get("path")) and (not item.get("repo") or n.get("repo", g.get("meta", {}).get("name")) == item["repo"])]
        row = {"name": item.get("name") or target, "endpoint": target, "matches": len(hits)}
        if len(hits) == 1:
            node = hits[0]
            row.update(id=node["id"], tables=changes(node["id"]))
        routes.append(row)
    return routes
