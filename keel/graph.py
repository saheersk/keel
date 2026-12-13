"""The graph model: node kinds, the floors (layers) they sit on, and small graph utilities.

A node is a dict with at least `id`, `name` and `kind`. An edge is {"source", "target", "kind", "line"?}.
"""

from __future__ import annotations

import collections

# Each floor of the hologram, top to bottom: (short name, what it means in plain words).
LAYERS = [
    ("Screens", "What people see and click: pages and the components they are built from."),
    ("App logic", "Code inside the web or mobile app that prepares data and sends requests to the server."),
    ("API", "The server's front doors: every address the apps can send a request to."),
    ("Server logic", "The back office: code that checks permissions, applies the business rules and queues slow work."),
    ("Data & outside", "Where things end up: database tables, and outside services such as email, storage or payments."),
    ("Tests", "Automated checks that use the system and fail if something breaks."),
]
LAYER_OF_KIND = {
    "page": 0, "component": 0,
    "hook": 1, "function_ts": 1,
    "endpoint": 2, "missing_endpoint": 2,
    "handler": 3, "function": 3, "service": 3, "job": 3,
    "table": 4, "external": 4,
    "test": 5,
}


def kind_key(n: dict) -> str:
    """Frontend functions are their own kind for layout and colour."""
    return "function_ts" if n["kind"] == "function" and n.get("lang") == "ts" else n["kind"]


def assign_layers(nodes: dict) -> None:
    for n in nodes.values():
        n["layer"] = LAYER_OF_KIND.get(kind_key(n), 3)


def clean_edges(nodes: dict, edges: list) -> list:
    """Drop edges whose ends are unknown, self-loops and duplicates (same source, target and kind)."""
    seen, clean = set(), []
    for e in edges:
        key = (e["source"], e["target"], e["kind"], e.get("connection"))
        if e["source"] in nodes and e["target"] in nodes and e["source"] != e["target"] and key not in seen:
            seen.add(key)
            clean.append(e)
    return clean


def adjacency(edges: list, skip: tuple = ()) -> tuple[dict, dict]:
    """(downstream, upstream) maps of node id -> list of neighbour ids."""
    down, up = collections.defaultdict(list), collections.defaultdict(list)
    for e in edges:
        if e["kind"] in skip:
            continue
        down[e["source"]].append(e["target"])
        up[e["target"]].append(e["source"])
    return down, up


def reach(start, neighbours: dict) -> set:
    """Every node reachable from `start` (one id or several), not counting the start itself unless it loops back."""
    stack = [start] if isinstance(start, str) else list(start)
    seen: set = set()
    while stack:
        x = stack.pop()
        for y in neighbours.get(x, ()):
            if y not in seen:
                seen.add(y)
                stack.append(y)
    return seen


def set_degrees(nodes: dict, edges: list) -> None:
    deg = collections.Counter()
    for e in edges:
        deg[e["source"]] += 1
        deg[e["target"]] += 1
    for n in nodes.values():
        n["degree"] = deg[n["id"]]
