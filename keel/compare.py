"""Compare maps of one product across branches or environments (production, uat, demo, dev).

The first map is the reference: for each of its findings, every other map says whether it is fixed there or
still open. Findings that exist only in another map are listed as new there. Findings are matched on the rule,
the unit and the code expression, never on line numbers, which move whenever code above them changes.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from . import git, pipeline

SEVERITY = {"high": 0, "medium": 1, "low": 2}


def load(spec: str, repo: Path) -> tuple[str, dict]:
    """A map folder, a graph.json file, or a git ref of `repo` (mapped now). Returns (name, graph)."""
    name, _, where = spec.partition("=") if "=" in spec and not Path(spec).exists() else ("", "", spec)
    p = Path(where)
    if p.is_dir() and (p / "graph.json").exists():
        p = p / "graph.json"
    if p.is_file():
        g = json.loads(p.read_text())
        return name or (p.parent.name if p.name == "graph.json" else p.stem), g
    if where.startswith("-") or not git.run(repo, "rev-parse", "--verify", "--quiet", "--end-of-options", where + "^{commit}"):
        raise RuntimeError(f"{where!r} is neither a map (a folder with graph.json) nor a git ref in {repo}")
    return name or where.split("/")[-1], pipeline.build(repo, head=where, local_paths=False)


def key(f: dict) -> str:
    """Stable identity of one finding across versions of the code."""
    code = re.findall(r"`([^`]+)`", f.get("tech") or "")
    expr = re.sub(r"\s+", "", code[0])[:80] if code else ""
    return f"{f['rule']}|{f.get('cause') or f['node']}|{expr}"


def _live(g: dict) -> list:
    return [f for f in g.get("findings", []) if f.get("scope") != "dev" and f.get("confidence") != "name-only"]


def _endpoints(g: dict) -> dict:
    return {n["id"]: n for n in g["nodes"] if n["kind"] == "endpoint"}


def compare(maps: list[tuple[str, dict]]) -> dict:
    """maps[0] is the reference. Result goes into the reference map as g["compare"]."""
    (ref_name, ref), others = maps[0], maps[1:]
    ref_live = _live(ref)
    ref_keys = {key(f): f for f in ref_live}
    ref_eps = _endpoints(ref)
    envs = []
    for name, g in others:
        live = _live(g)
        keys = {key(f): f for f in live}
        eps = _endpoints(g)
        by_id = {n["id"]: n for n in g["nodes"]}
        ref_code = {n["id"]: n.get("code") for n in ref["nodes"]}
        changed = {n["id"] for n in g["nodes"] if n["id"] in ref_code and n.get("code") != ref_code[n["id"]]}
        envs.append(
            {
                "name": name,
                "head": (g.get("meta") or {}).get("head"),
                "fixed": [f["id"] for k, f in ref_keys.items() if k not in keys],
                "open": [f["id"] for k, f in ref_keys.items() if k in keys],
                # a fix that comes with a change to that unit is likelier to be real than one where the unit vanished
                "gone": [f["id"] for k, f in ref_keys.items() if k not in keys and (f.get("cause") or f["node"]) not in by_id],
                "touched": [f["id"] for k, f in ref_keys.items() if k not in keys and (f.get("cause") or f["node"]) in changed],
                "new": [
                    {k2: f[k2] for k2 in ("id", "rule", "category", "severity", "title", "plain", "tech", "fix", "file", "line", "node", "confidence") if k2 in f}
                    | {"nodeName": by_id.get(f["node"], {}).get("name", f["node"])}
                    for k, f in sorted(keys.items(), key=lambda kv: SEVERITY[kv[1]["severity"]])
                    if k not in ref_keys
                ],
                "endpointsAdded": sorted(eps[e]["name"] for e in eps.keys() - ref_eps.keys()),
                "endpointsRemoved": sorted(ref_eps[e]["name"] for e in ref_eps.keys() - eps.keys()),
                "unitsChanged": len(changed),
            }
        )
    return {"reference": ref_name, "referenceHead": (ref.get("meta") or {}).get("head"), "envs": envs}


def render(ref_name: str, ref: dict, cmp: dict) -> str:
    """Plain-text summary for the terminal."""

    live = _live(ref)
    lines = [f"keel compare · reference: {ref_name} ({len(live)} problems)", ""]
    for env in cmp["envs"]:
        lines.append(f"{ref_name} → {env['name']}: {len(env['fixed'])} fixed · {len(env['open'])} still open · {len(env['new'])} new · {env['unitsChanged']} units changed")
        if env["endpointsAdded"] or env["endpointsRemoved"]:
            lines.append(f"  endpoints: +{len(env['endpointsAdded'])} −{len(env['endpointsRemoved'])}")
    lines.append("")
    if cmp["envs"]:
        names = [e["name"] for e in cmp["envs"]]
        lines.append("PROBLEMS IN " + ref_name.upper() + "   " + "  ".join(f"{n[:10]:>10}" for n in names))
        for f in sorted(live, key=lambda f: SEVERITY[f["severity"]])[:40]:
            marks = "  ".join(f"{('fixed' if f['id'] in e['fixed'] else 'open'):>10}" for e in cmp["envs"])
            lines.append(f"  {f['severity'][:4]:4} {_short(f['title'], 44):44} {marks}")
        if len(live) > 40:
            lines.append(f"  … and {len(live) - 40} more in the viewer")
        for env in cmp["envs"]:
            if env["new"]:
                lines += ["", f"NEW IN {env['name'].upper()} (not in {ref_name})"]
                lines += [f"  {f['severity'][:4]:4} {_short(f['title'], 44):44} {f['file'] or ''}" for f in env["new"][:15]]
    return "\n".join(lines)


def _short(s: str, n: int) -> str:
    s = s.replace("`", "")
    return s if len(s) <= n else s[: n - 1] + "…"
