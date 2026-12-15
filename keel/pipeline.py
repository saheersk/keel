"""The whole analysis, start to finish: source -> graph -> corrections -> impact, coverage, findings, brief."""

from __future__ import annotations

import copy
import hashlib
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from . import brief, cache, config, coverage, diff, findings, git, graph, identity, impact, merges, progress, reach, system, team
from .analyzers import analyze_tree, combine, typescript

# keel watch keeps parsed files in memory and re-analyzes on every save: writing each working-tree
# analysis to the disk cache would only slow it down (git refs are still cached).
CACHE_TREE = True


def analyze_ref(repo: Path, ref: str | None, defer=False) -> dict:
    """Analyze the working tree (ref=None) or a git ref."""
    key = cache.ref_key(repo, ref) if ref else cache.tree_key(repo) if CACHE_TREE else None
    if key:
        key += ":deferred" if defer else ""
    key = key and hashlib.sha1(key.encode()).hexdigest()
    raw = cache.get(key)
    if raw is not None:
        raw["_cacheKey"] = key
        return raw
    failed = typescript.INCOMPLETE
    if not ref:
        result = analyze_tree(repo, defer=defer)
    else:
        with tempfile.TemporaryDirectory(prefix="keel-") as tmp:
            git.extract_ref(repo, ref, Path(tmp))
            result = analyze_tree(Path(tmp), defer=defer)
    if typescript.INCOMPLETE != failed:
        # Node was missing or failed: caching this would show "no screens" until the code changed.
        result["_cacheKey"] = None
        return result
    # later steps (corrections, diff, findings) change the analysis in place: store a clean copy
    cache.put(key, copy.deepcopy(result))
    result["_cacheKey"] = key
    return result


def _totals(nodes, found) -> dict:
    """What one side of a comparison holds, for the PR map's before / after columns."""
    nodes = list(nodes)
    kinds = [n.get("kind") for n in nodes]
    return {"units": len(nodes), "endpoints": kinds.count("endpoint"), "screens": kinds.count("page"),
            "tables": kinds.count("table"), "tests": kinds.count("test"), "issues": len(found),
            "high": sum(f.get("severity") == "high" for f in found)}


def _commit_steps(roots, base, head, nodes, changed) -> list[dict]:
    """Each commit of the change with the changed units it touched, so a review can step through them in order.
    One repository and one shared ref only; units are matched by file."""
    if len(roots) != 1 or "=" in base or (head and "=" in head):
        return []
    by_file: dict = {}
    for nid in changed:
        f = nodes.get(nid, {}).get("file")
        if f:
            by_file.setdefault(f, []).append(nid)
    steps = []
    for c in git.commits(roots[0], base, head):
        ids = list(dict.fromkeys(nid for f in c.pop("files") for nid in by_file.get(f, ())))
        if ids:
            steps.append({**c, "changed": ids})
    return steps


def build(repo: Path, base: str | None = None, head: str | None = None, measured: Path | None = None, local_paths: bool = True, repos=()) -> dict:
    """Map `repo` (or `head`), compared with `base` when given. `local_paths=False` leaves out the absolute repo path."""
    repo = repo.resolve()
    cfg = config.load(repo)
    roots, services = repository_roots(repo, repos, cfg)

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
        parts = {x.name: analyze_ref(x, refs.get(x.name, ref), True) for x in roots}
        hosts = {k: v.name for k, v in services.items()}
        keys = [(name, part.get("_cacheKey")) for name, part in parts.items()]
        cache_id = hashlib.sha256(repr((keys, hosts)).encode()).hexdigest() if all(key for _, key in keys) else None
        combined = cache.get(cache_id)
        if combined is None:
            combined = combine(parts, hosts)
            cache.put(cache_id, combined)
        combined["_cacheKey"] = cache_id
        return combined

    progress.stage(f"mapping {head or 'the working tree'}")
    cur = snapshot(head)
    change = None
    if base:
        progress.stage(f"mapping {base} to compare")
        before = snapshot(base)
        config.apply(before, cfg)
        config.apply(cur, cfg)
        change = diff.apply(cur, before)
        change.update(
            base=base, head=head or "working tree", newMissing=[n["id"] for n in cur["nodes"].values() if n["kind"] == "missing_endpoint" and n["id"] not in before["nodes"]]
        )
        change["commits"] = _commit_steps(roots, base, head, cur["nodes"], change["changed"])
    else:
        config.apply(cur, cfg)
    nodes, edges = cur["nodes"], cur["edges"]
    for root in roots:
        prefix = root.name + "/" if len(roots) > 1 else ""
        git.annotate_owners(nodes, {prefix + k: v for k, v in _ownership(root).items()})
    system.externals(nodes, cfg)
    graph.set_degrees(nodes, edges)
    cov = coverage.compute(nodes, edges, measured)
    progress.stage("checking for issues")
    found = _findings(cur, cfg)
    assignments = cfg.get("owners") or {}
    blamed = _blame(roots, found)
    for issue in found:
        target = issue.get("cause") or issue["node"]
        owners = nodes.get(target, {}).get("owners") or []
        assigned = assignments.get(issue["id"]) or assignments.get(target)
        line_owner = blamed.get((issue.get("file"), issue.get("line")))
        issue["owner"] = assigned or line_owner or (owners[0]["name"] if owners else None)
        issue["ownerSource"] = "assigned" if assigned else "line" if line_owner else "history" if owners else "unassigned"
    findings.mark(nodes, found)
    if change is not None:
        old = _findings(before, cfg)
        change["newFindings"] = identity.introduced(old, found)
        fixed = set(identity.introduced(found, old))
        change["fixedFindings"] = [{k: f.get(k) for k in ("title", "severity", "category", "file")} for f in old if f["id"] in fixed][:200]
        change["totals"] = {"before": _totals(before["nodes"].values(), old),
                            "after": _totals([n for n in nodes.values() if n.get("change") != "removed"], found)}
        change["impact"] = impact.compute(cur, before, change, found, old)
    g = {
        "meta": {
            "name": repo.name,
            "repo": str(repo) if local_paths else None,
            "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "head": git.run(repo, "rev-parse", "--short", head or "HEAD"),
            # the branch that was mapped: --head when it names one, else the checked-out branch
            "branch": head if head and not all(c in "0123456789abcdef" for c in head) else git.run(repo, "rev-parse", "--abbrev-ref", "HEAD"),
            "dirty": not head and bool(git.run(repo, "status", "--porcelain")),
            "layers": [{"name": name, "about": about} for name, about in graph.LAYERS],
        },
        "nodes": list(nodes.values()),
        "edges": edges,
        "diff": change,
        "coverage": cov,
        "findings": found,
        "servers": cur.get("servers", []),
        "gateways": system.gateways(cur.get("proxies", []), nodes, cur.get("ports", {}), cfg),
        "infra": system.infra(cfg),
        "skippedFiles": cur.get("skippedFiles", []),
        "notices": cur.get("notices", []),  # parts of the code keel could not read, shown at the top of the viewer
        "issues": structural_issues(nodes, edges),
        "merges": merges.recent(repo, head or "HEAD") if change is None else [],  # the PR map lists these
        "callers": reach.breakdown(nodes, edges, cur.get("unresolvedCalls")),
        "packages": cur.get("packages") or {"local": [], "libraries": []},
        "parseErrors": cur.get("parseErrors", []),
        "config": {
            "file": config.FILENAME,
            "exists": (repo / config.FILENAME).exists(),
            "watch": cfg.get("watch", []),
            "ui": cfg.get("ui", {}),
            "capacity": cfg.get("capacity", {}),
            "infra": cfg.get("infra", {}),
        },
    }
    called = {e["target"] for e in edges if e["kind"] == "http" and e.get("change") != "removed" and not nodes.get(e["source"], {}).get("servers")}
    endpoints = [n for n in nodes.values() if n["kind"] == "endpoint" and n.get("change") != "removed"]
    g["mapping"] = dict(
        total=len(endpoints),
        linked=sum(n["id"] in called for n in endpoints),
        ambiguous=[n["id"] for n in nodes.values() if n.get("candidates")],
        missing=[n["id"] for n in nodes.values() if n["kind"] == "missing_endpoint" and not n.get("candidates")],
        inferred=[n["id"] for n in endpoints if n["method"] == "ANY" and n["id"] in called],
    )
    team.reconcile(g, repo)
    g["brief"] = brief.build(g)
    progress.end()
    return g


def _ownership(root: Path) -> dict:
    """git history per file, cached by the commit it was read at (history below a commit never changes)."""
    head = git.run(root, "rev-parse", "HEAD")
    key = head and hashlib.sha1(f"owners:{root}:{head}:{cache._code_stamp()}".encode()).hexdigest()
    got = cache.get(key)
    if got is not None:
        return got
    own = git.ownership(root)
    out = {f: {**v, "authors": dict(v["authors"])} for f, v in own.items()}
    cache.put(key, out)
    return out


def _blame(roots: list, found: list) -> dict:
    """(file, line) -> who last changed the flagged line: `git blame`, run in parallel, one cache entry per repo
    keyed by the files' content and the lines asked for."""
    from concurrent.futures import ThreadPoolExecutor

    wanted: dict = {}
    for issue in found:
        if issue.get("file") and issue.get("line"):
            wanted.setdefault(issue["file"], set()).add(issue["line"])
    out: dict = {}
    for root in roots:
        if not wanted or not git.is_repo(root):
            continue
        prefix = root.name + "/" if len(roots) > 1 else ""
        jobs = {f[len(prefix):]: sorted(lines) for f, lines in wanted.items() if f.startswith(prefix) and (root / f[len(prefix):]).is_file()}
        digest = hashlib.sha1(f"blame:{root}".encode())
        for rel in sorted(jobs):
            digest.update(f"{rel}:{jobs[rel]}:".encode() + hashlib.sha1((root / rel).read_bytes()).digest())
        key = digest.hexdigest()
        got = cache.get(key)
        if got is None:
            with ThreadPoolExecutor(8) as pool:
                found_lines = pool.map(lambda rel, root=root, jobs=jobs: (rel, git.blame_lines(root, rel, jobs[rel])), jobs)
                got = {rel: {str(n): a for n, a in lines.items()} for rel, lines in found_lines}
            cache.put(key, got)
        for rel, lines in got.items():
            for n, author in lines.items():
                out[(prefix + rel, int(n))] = author
    return out


def _findings(analysis: dict, cfg: dict) -> list:
    key = analysis.get("_cacheKey")
    if key:
        key = hashlib.sha256(f"findings:{key}:{cfg!r}".encode()).hexdigest()
        saved = cache.get(key)
        if saved is not None:
            return saved
    found = findings.scan(analysis["nodes"], analysis["edges"], set(cfg.get("publicEndpoints", [])), cfg.get("rules", {}), cfg.get("customRules", []), cfg)
    result = findings.drop_ignored(found, set(cfg.get("ignore", [])))
    cache.put(key, result)
    return result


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


def repository_roots(repo, repos, cfg):
    services = {k: (repo / v).resolve() for k, v in cfg.get("services", {}).items() if isinstance(v, str) and "://" not in v}
    roots = list(dict.fromkeys([repo, *[Path(x).resolve() for x in repos], *[(repo / x).resolve() for x in cfg.get("repos", [])], *[x for x in services.values() if x.is_dir()]]))
    if any(not root.is_dir() for root in roots) or len(set(x.name for x in roots)) != len(roots):
        raise RuntimeError("Use existing repository directories with distinct names.")
    return roots, services
