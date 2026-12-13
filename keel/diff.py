"""Change impact: compare two analyses of the same repo and find what changed and everything upstream of it."""

from __future__ import annotations

from .graph import adjacency, reach

KEY = ("source", "target", "kind")


def _key(e: dict) -> tuple:
    return tuple(e[k] for k in KEY)


def apply(cur: dict, base: dict) -> dict:
    """Mark nodes/edges in `cur` as added/modified/removed vs `base`, and mark what the changes impact.

    Returns {"changed": [ids], "impacted": [ids], "radius": {id: {"endpoints", "screens"}}}.
    Removed nodes and edges are copied into `cur` so the map can still show them.
    """
    nodes, edges = cur["nodes"], cur["edges"]
    changed = []
    for nid, n in nodes.items():
        b = base["nodes"].get(nid)
        if b is None:
            n["change"] = "added"
        elif b.get("hash") and n.get("hash") and b["hash"] != n["hash"]:
            n["change"] = "modified"
        if n.get("change"):
            changed.append(nid)
    for nid, b in base["nodes"].items():
        if nid not in nodes:
            nodes[nid] = dict(b, change="removed")
            changed.append(nid)
    cur_keys = {_key(e) for e in edges}
    edges += [dict(e, change="removed") for e in base["edges"] if _key(e) not in cur_keys and e["source"] in nodes and e["target"] in nodes]
    base_keys = {_key(e) for e in base["edges"]}
    for e in edges:
        if "change" not in e and _key(e) not in base_keys:
            e["change"] = "added"
    for e in edges:  # a new or removed call changes its caller
        if e.get("change") and e["source"] not in changed:
            changed.append(e["source"])
            nodes[e["source"]].setdefault("change", "modified")

    _, up = adjacency(edges)  # tests included: a test that runs changed code is impacted (worth re-running)
    impacted = {x for x in reach(changed, up) if not nodes[x].get("change")}
    for x in impacted:
        nodes[x]["impacted"] = True
    radius = {}
    for c in changed:  # blast radius of each change on its own
        above = reach(c, up) - {c}
        radius[c] = {"endpoints": sum(nodes[x]["kind"] == "endpoint" for x in above),
                     "screens": sum(nodes[x]["kind"] == "page" for x in above)}
    return {"changed": changed, "impacted": sorted(impacted), "radius": radius}
