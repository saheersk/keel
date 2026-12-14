"""Project business-facing evidence from the call graph without scoring risk or guessing revenue."""

from collections import defaultdict, deque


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
        # Keep one shortest path per table, with deterministic ties even in cyclic call graphs.
        pending, parent, paths = deque([start]), {start: None}, {}
        while pending:
            current = pending.popleft()
            for table in sorted(writes[current]):
                if table in paths:
                    continue
                path = [table]
                cursor = current
                while cursor is not None:
                    path.append(cursor)
                    cursor = parent[cursor]
                paths[table] = list(reversed(path))
            for child in sorted(downstream[current]):
                if child not in parent:
                    parent[child] = current
                    pending.append(child)
        return paths

    routes = []
    for item in g.get("config", {}).get("watch", []):
        if not isinstance(item, dict) or not item.get("endpoint"):
            continue
        target = item["endpoint"]
        hits = [n for n in endpoints if target in (n["id"], n["name"], n.get("path")) and (not item.get("repo") or n.get("repo", g.get("meta", {}).get("name")) == item["repo"])]
        row = {"name": item.get("name") or target, "endpoint": target, "matches": len(hits)}
        if len(hits) == 1:
            node = hits[0]
            paths = changes(node["id"])
            row.update(id=node["id"], tables=sorted(paths), paths=paths)
        routes.append(row)
    return routes
