"""Bounded evidence paths for the Architecture workspace."""
from collections import defaultdict

from .graph import adjacency, reach

EVENTS = {"Publishes", "Publishes changes", "Captures changes", "Binds queue", "Consumed by", "Dead-letters to", "Retries through"}


def summarize(data):
    links = data["links"]
    events = defaultdict(list)
    waits = [e for e in links if e["kind"] == "Blocked by"]
    down, _ = adjacency(waits)
    for edge in waits:
        edge["cycle"] = edge["source"] in reach(edge["target"], down)
    for edge in links:
        if edge["kind"] in EVENTS:
            events[edge["source"]].append(edge)
    paths = []

    def follow(route, steps):
        if len(paths) >= 500:
            return
        choices = events.get(route[-1])
        if not choices or len(route) >= 16 or route[-1] in route[:-1] or steps and steps[-1] == "Consumed by":
            paths.append(dict(ids=route, steps=steps, cycle=route[-1] in route[:-1]))
            return
        for edge in choices:
            follow([*route, edge["target"]], [*steps, edge["kind"]])

    targets = {e["target"] for group in events.values() for e in group}
    covered = set()
    for key in sorted(events, key=lambda k: k in targets):
        if key not in covered:
            start = len(paths)
            follow([key], [])
            covered.update(i for path in paths[start:] for i in path["ids"])
    data["eventPaths"] = paths

    orders = {}
    for i, tx in enumerate(data["transactions"]):
        tables = list(dict.fromkeys(s["table"] for s in tx["steps"] if s["action"] in {"Lock", "Update", "Delete"}))
        for a, b in zip(tables, tables[1:], strict=False):
            other = orders.get((tx["repo"], b, a))
            if other is not None:
                tx["opposite"] = other + 1
                data["transactions"][other]["opposite"] = i + 1
            orders[tx["repo"], a, b] = i
