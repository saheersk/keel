"""Test coverage from the graph: which units each test runs through, and what is left untested.

Static reach says a test *runs through* a unit, not that every branch in it is checked. A coverage.py
JSON report (`--coverage`) adds measured line coverage on top.
"""

from __future__ import annotations

import collections
import json
from pathlib import Path

from .graph import adjacency, reach

BACKEND = ("endpoint", "handler", "function", "service", "job")
FRONTEND = ("page", "component", "hook")
MAX_TESTED_BY = 12


def compute(nodes: dict, edges: list, measured: Path | None = None) -> dict:
    """Annotate nodes with `tests`/`testedBy` (and `lineCoverage` when measured); return the summary."""
    down, _ = adjacency(edges, skip=("tests",))
    starts = collections.defaultdict(list)
    for e in edges:
        if e["kind"] == "tests":
            starts[e["source"]].append(e["target"])
    tested_by = collections.defaultdict(list)
    tests = [n for n in nodes.values() if n["kind"] == "test"]
    for t in tests:
        hit = set(starts[t["id"]]) | reach(starts[t["id"]], down)
        t["reach"] = len(hit)
        for x in hit:
            tested_by[x].append(t["id"])
    for n in nodes.values():
        if n["kind"] not in ("test", "external", "missing_endpoint"):
            n["tests"] = len(tested_by[n["id"]])
            n["testedBy"] = tested_by[n["id"]][:MAX_TESTED_BY]
    if measured:
        apply_measured(nodes, read_report(Path(measured)))

    def area(kinds):
        units = [n for n in nodes.values() if n["kind"] in kinds and n.get("change") != "removed"]
        return {"total": len(units), "covered": sum(1 for n in units if n["tests"])}

    writes = collections.defaultdict(set)
    callers = collections.defaultdict(set)
    for e in edges:
        if e["kind"] == "writes":
            writes[e["source"]].add(e["target"].removeprefix("table:"))
        elif e["kind"] == "http":
            callers[e["target"]].add(nodes[e["source"]]["name"])
    untested = sorted((risk(n, nodes, writes, callers, down) for n in nodes.values() if n["kind"] == "endpoint" and not n["tests"]), key=lambda r: -r["score"])
    return {
        "tests": len(tests),
        "measured": bool(measured),
        "backend": area(BACKEND),
        "endpoints": area(("endpoint",)),
        "frontend": area(FRONTEND),
        "tables": area(("table",)),
        "untestedEndpoints": untested,
        "thinEndpoints": sorted(n["id"] for n in nodes.values() if n["kind"] == "endpoint" and n["tests"] == 1),
        "untestedFunctions": [
            n["id"] for n in sorted((n for n in nodes.values() if n["kind"] in ("function", "service", "handler", "job") and not n["tests"]), key=lambda n: -n.get("degree", 0))
        ],
        "frontendTests": any(n["kind"] == "test" and n.get("lang") == "ts" for n in nodes.values()),
    }


def risk(n: dict, nodes: dict, tables: dict, callers: dict, down: dict) -> dict:
    """What an untested endpoint can break: tables it writes, outside services and jobs it reaches, screens that call it."""
    below = reach(n["id"], down)
    writes = sorted({t for x in below for t in tables.get(x, ())})
    external = sorted({nodes[x]["name"] for x in below if x in nodes and nodes[x]["kind"] in ("external", "job")})
    screens = sorted(callers.get(n["id"], ()))
    return {"id": n["id"], "writes": writes, "external": external, "screens": screens, "score": 3 * len(writes) + 3 * len(external) + len(screens)}


def apply_measured(nodes: dict, report: dict) -> None:
    """Match path components to avoid applying a.ts data to data.ts."""
    files = report.get("files", {})
    for n in nodes.values():
        if n.get("lang") not in ("py", "ts") or not n.get("file") or not n.get("line"):
            continue
        path = n["file"].replace(chr(92), "/")
        rec = files.get(path)
        if not rec:
            matches = [v for k, v in files.items() if ("/" + path).endswith("/" + k.removeprefix("./")) or ("/" + k).endswith("/" + path)]
            rec = matches[0] if len(matches) == 1 else None
        if not rec:
            continue
        lo, hi = n["line"], n.get("endLine", n["line"])
        ran = [x for x in rec.get("executed_lines", []) if lo <= x <= hi]
        miss = [x for x in rec.get("missing_lines", []) if lo <= x <= hi]
        if ran or miss:
            n["lineCoverage"] = round(len(ran) / (len(ran) + len(miss)), 3)
            n["missingLines"] = miss[:40]


def read_report(path):
    """Normalize coverage.py, Istanbul statements and LCOV line hits."""
    raw = path.read_text()
    hits = collections.defaultdict(dict)
    if raw.lstrip().startswith("{"):
        data = json.loads(raw)
        if "files" in data:
            return data
        for key, record in data.items():
            name = record.get("path", key)
            for sid, loc in record.get("statementMap", {}).items():
                line = loc["start"]["line"]
                hits[name][line] = max(hits[name].get(line, 0), record["s"].get(sid, 0))
    else:
        name = None
        for row in raw.splitlines():
            if row.startswith("SF:"):
                name = row[3:]
            if name and row.startswith("DA:"):
                line, count, *_ = row[3:].split(",")
                hits[name][int(line)] = int(count)
    return {"files": {name: {"executed_lines": [i for i, c in lines.items() if c], "missing_lines": [i for i, c in lines.items() if not c]} for name, lines in hits.items()}}
