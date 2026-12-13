"""Language analyzers. Each reads source text only (nothing in the target repo is imported or run)
and returns plain dicts of nodes and edges; `analyze_tree` merges them into one graph."""

from __future__ import annotations

from pathlib import Path

from .. import graph, linking
from . import python, typescript


def analyze_tree(repo: Path) -> dict:
    """Analyze every supported language under `repo` and link them: {"nodes": {id: node}, "edges": [...], "parseErrors": [...]}."""
    py = python.analyze(repo)
    ts = typescript.analyze(repo)
    nodes = {n["id"]: n for n in py["nodes"]}
    nodes.update({n["id"]: n for n in ts["nodes"]})
    edges = py["edges"] + ts["edges"]
    linking.link_http(nodes, edges, ts["httpCalls"])
    linking.link_tests(nodes, edges, py.get("tests", []))
    graph.assign_layers(nodes)
    return {"nodes": nodes, "edges": graph.clean_edges(nodes, edges), "parseErrors": py.get("parseErrors", [])}
