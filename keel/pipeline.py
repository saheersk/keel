"""The whole analysis, start to finish: source -> graph -> corrections -> impact, coverage, findings, brief."""

from __future__ import annotations

import tempfile
from datetime import datetime, timezone
from pathlib import Path

from . import brief, config, coverage, diff, findings, git, graph
from .analyzers import analyze_tree, combine


def analyze_ref(repo: Path, ref: str | None, defer=False) -> dict:
    """Analyze the working tree (ref=None) or a git ref."""
    if not ref:
        return analyze_tree(repo, defer=defer)
    with tempfile.TemporaryDirectory(prefix="keel-") as tmp:
        git.extract_ref(repo, ref, Path(tmp))
        return analyze_tree(Path(tmp), defer=defer)


def build(repo: Path, base: str | None = None, head: str | None = None, measured: Path | None = None, local_paths: bool = True, repos=()) -> dict:
    """Map `repo` (or `head`), compared with `base` when given. `local_paths=False` leaves out the absolute repo path."""
    repo = repo.resolve()
    cfg = config.load(repo)
    services = {k: (repo / v).resolve() for k, v in cfg.get("services", {}).items() if isinstance(v, str) and "://" not in v}
    roots = list(dict.fromkeys([repo, *[Path(x).resolve() for x in repos], *[(repo / x).resolve() for x in cfg.get("repos", [])], *[x for x in services.values() if x.is_dir()]]))
    if any(not root.is_dir() for root in roots) or len(set(x.name for x in roots)) != len(roots):
        raise RuntimeError("Use existing repository directories with distinct names.")

    def snapshot(ref):
        if len(roots) == 1:
            return analyze_ref(repo, ref)
        refs = {}
        if ref and "=" in ref:
            try:
                refs = dict(pair.split("=", 1) for pair in ref.split(","))
            except ValueError as exc:
                raise RuntimeError("Use a shared ref or name=ref,name=ref.") from exc
            if set(refs) != {x.name for x in roots} or not all(refs.values()):
                raise RuntimeError("Specify exactly one git ref per repo directory.")
        return combine({x.name: analyze_ref(x, refs.get(x.name, ref), True) for x in roots}, {k: v.name for k, v in services.items()})

    cur = snapshot(head)
    change = None
    if base:
        before = snapshot(base)
        config.apply(before, cfg)
        config.apply(cur, cfg)
        change = diff.apply(cur, before)
        change.update(
            base=base, head=head or "working tree", newMissing=[n["id"] for n in cur["nodes"].values() if n["kind"] == "missing_endpoint" and n["id"] not in before["nodes"]]
        )
    else:
        config.apply(cur, cfg)
    nodes, edges = cur["nodes"], cur["edges"]
    for root in roots:
        prefix = root.name + "/" if len(roots) > 1 else ""
        git.annotate_owners(nodes, {prefix + k: v for k, v in git.ownership(root).items()})
    graph.set_degrees(nodes, edges)
    cov = coverage.compute(nodes, edges, measured)
    found = _findings(cur, cfg)
    findings.mark(nodes, found)
    if change is not None:
        before_ids = {f["id"] for f in _findings(before, cfg)}
        change["newFindings"] = [f["id"] for f in found if f["id"] not in before_ids]
    g = {
        "meta": {
            "name": repo.name,
            "repo": str(repo) if local_paths else None,
            "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "head": git.run(repo, "rev-parse", "--short", head or "HEAD"),
            "branch": git.run(repo, "rev-parse", "--abbrev-ref", "HEAD"),
            "dirty": not head and bool(git.run(repo, "status", "--porcelain")),
            "layers": [{"name": name, "about": about} for name, about in graph.LAYERS],
        },
        "nodes": list(nodes.values()),
        "edges": edges,
        "diff": change,
        "coverage": cov,
        "findings": found,
        "servers": cur.get("servers", []),
        "skippedFiles": cur.get("skippedFiles", []),
        "issues": structural_issues(nodes, edges),
        "parseErrors": cur.get("parseErrors", []),
        "config": {
            "file": config.FILENAME,
            "exists": (repo / config.FILENAME).exists(),
            "watch": cfg.get("watch", []),
            "ui": cfg.get("ui", {}),
            "capacity": cfg.get("capacity", {}),
        },
    }
    g["brief"] = brief.build(g)
    return g


def _findings(analysis: dict, cfg: dict) -> list:
    found = findings.scan(analysis["nodes"], analysis["edges"], set(cfg.get("publicEndpoints", [])), cfg.get("rules", {}), cfg.get("customRules", []), cfg)
    return findings.drop_ignored(found, set(cfg.get("ignore", [])))


ENTRY_NAMES = ("main", "__init__", "__repr__", "__str__")


def structural_issues(nodes: dict, edges: list) -> dict:
    """Wiring problems: calls to endpoints that do not exist, endpoints no app calls, code nothing uses."""
    has_caller = {e["target"] for e in edges}
    http_targets = {e["target"] for e in edges if e["kind"] == "http"}
    live = [n for n in nodes.values() if n.get("change") != "removed"]
    return {
        "missingEndpoints": [n["id"] for n in live if n["kind"] == "missing_endpoint"],
        "endpointsWithoutClient": sorted(n["id"] for n in live if n["kind"] == "endpoint" and n["id"] not in http_targets) if any(x["kind"] == "page" for x in live) else [],
        "unreferenced": sorted(
            n["id"]
            for n in live
            if n["kind"] in ("function", "service", "component", "hook")
            and n["id"] not in has_caller
            and "." not in n["name"]
            and not n.get("referenced")
            and n["name"] not in ENTRY_NAMES
        ),
    }
