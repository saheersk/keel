"""Run keel on real open-source apps and score it against bench/apps.json.

    python bench/run.py            # clone (once), analyze, print the score
    python bench/run.py --check    # also exit 1 when a must-find is missed or a known false alarm comes back
    python bench/run.py robot-shop # one app

Clones go to bench/.repos (git-ignored), shallow, at the pinned commit.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from keel import pipeline  # noqa: E402

NEAR = 3  # lines


def clone(name: str, app: dict) -> Path:
    dest = HERE / ".repos" / name
    if (dest / ".git").exists() and subprocess.run(["git", "-C", str(dest), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip() == app["commit"]:
        return dest
    dest.mkdir(parents=True, exist_ok=True)
    git = ["git", "-C", str(dest)]
    subprocess.run([*git, "init", "-q"], check=True)
    subprocess.run([*git, "fetch", "-q", "--depth", "1", app["url"], app["commit"]], check=True)
    subprocess.run([*git, "-c", "advice.detachedHead=false", "checkout", "-q", "-f", "FETCH_HEAD"], check=True)
    return dest


def markers(repo: Path) -> list:
    """Juice Shop's own answer key: lines it marks `vuln-code-snippet vuln-line <challenge>`."""
    out = []
    for p in repo.rglob("*.ts"):
        rel = p.relative_to(repo).as_posix()
        if "node_modules" in rel or "codefixes" in rel or rel == "lib/codingChallenges.ts":
            continue
        for i, line in enumerate(p.read_text(errors="ignore").splitlines(), 1):
            m = re.search(r"vuln-code-snippet vuln-line (.+)$", line)
            if m:
                out.append((rel, i, m.group(1).strip()))
    return out


def score(name: str, app: dict, g: dict) -> dict:
    fs = [f for f in g["findings"] if f.get("confidence") != "name-only"]
    hit = lambda e: [f for f in fs if f["rule"] == e["rule"] and f["file"] == e["file"] and abs((f.get("line") or 0) - e["line"]) <= NEAR]  # noqa: E731
    found = [e for e in app.get("must_find", []) if hit(e)]
    missed = [e for e in app.get("must_find", []) if not hit(e)]
    back = []
    for e in app.get("false_alarms", []):
        for f in fs:
            if f["rule"] == e["rule"] and (f["file"] or "").startswith(e["file"]) and f["severity"] == e.get("severity", f["severity"]):
                back.append((e, f))
    known = {(e["file"], e["rule"]) for e in app.get("must_find", []) + app.get("reviewed", [])}
    high = [f for f in fs if f["severity"] == "high" and f["category"] == "security"]
    unreviewed = [f for f in high if (f["file"], f["rule"]) not in known]
    by = {n["id"]: n for n in g["nodes"]}
    m = app.get("map", {})
    tables = {n["name"] for n in g["nodes"] if n["kind"] == "table"}
    jobs = {n["name"] for n in g["nodes"] if n["kind"] == "job"}
    links = {(by[e["source"]]["name"], by[e["target"]]["name"]) for e in g["edges"] if e["kind"] == "http" and e["target"] in by and e["source"] in by}
    map_missing = [f"table {t}" for t in m.get("tables", []) if t not in tables] + [f"job {j}" for j in m.get("jobs", []) if j not in jobs]
    endpoints = {n["name"] for n in g["nodes"] if n["kind"] == "endpoint"}
    map_missing += [f"endpoint {e}" for e in m.get("endpoints", []) if e not in endpoints]
    map_missing += [f"link {a} → {b}" for a, b in m.get("http", []) if (a, b) not in links]
    if len(tables) < m.get("tables_at_least", 0):
        map_missing.append(f"only {len(tables)} tables (expected at least {m['tables_at_least']})")
    res = {"found": found, "missed": missed, "falseBack": back, "unreviewed": unreviewed, "mapMissing": map_missing,
           "tables": len(tables), "links": len(links), "findings": len(fs)}
    if app.get("markers"):
        mk = markers(Path(g["meta"]["repo"]))
        res["markers"] = len(mk)
        res["markersHit"] = [x for x in mk if any(f["file"] == x[0] and abs((f.get("line") or 0) - x[1]) <= NEAR for f in fs)]
    return res


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("apps", nargs="*")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    spec = json.loads((HERE / "apps.json").read_text())["apps"]
    failed = False
    for name in args.apps or spec:
        app = spec[name]
        repo = clone(name, app)
        t = time.perf_counter()
        g = pipeline.build(repo)
        took = time.perf_counter() - t
        r = score(name, app, g)
        must = len(app.get("must_find", []))
        print(f"\n{name}  ({took:.1f}s, {r['findings']} findings, {r['tables']} tables, {r['links']} service/API links)")
        print(f"  real problems found   {len(r['found'])}/{must}")
        for e in r["missed"]:
            print(f"    MISSED  {e['file']}:{e['line']}  {e['rule']}  ({e['why']})")
        print(f"  old false alarms back {len(r['falseBack'])}")
        for e, f in r["falseBack"]:
            print(f"    BACK    {f['file']}:{f.get('line')}  {f['rule']}  ({e['why']})")
        if "markers" in r:
            print(f"  marked vulnerable lines keel lands on  {len(r['markersHit'])}/{r['markers']}  (many are config or logic flaws outside keel's rules)")
        print(f"  map parts missing     {len(r['mapMissing'])}" + "".join(f"\n    MISSING {x}" for x in r["mapMissing"]))
        if r["unreviewed"]:
            print(f"  high security findings not in the answer key ({len(r['unreviewed'])}): review and add to apps.json")
            for f in r["unreviewed"]:
                print(f"    ?       {f['file']}:{f.get('line')}  {f['rule']}")
        failed |= bool(r["missed"] or r["falseBack"] or r["mapMissing"])
    if args.check and failed:
        print("\nbench: FAILED", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
