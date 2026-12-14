"""Score architecture links against bench/architecture.json: precision and recall per link type.

    python bench/architecture.py            # clone the apps (once), map them, print the score
    python bench/architecture.py --check    # also exit 1 on a link that is not in the answer key, or a listed link that went missing
    python bench/architecture.py --print robot-shop   # every link keel finds in one sample, to review when extending the key

The key lists every relationship of the scored types that a person checked in the source, so extra links count against precision.
Links keel cannot see yet are listed under `missed` with the reason; they count against recall but do not fail --check.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from run import clone  # noqa: E402

from keel import architecture, config, pipeline  # noqa: E402


def links(sample: dict, root: Path) -> set:
    """The links keel reports for the sample, by type and resource name. The code map is built too, so code units have their names."""
    paths = [(root / p).resolve() for p in sample["paths"]]
    g = pipeline.build(paths[0], repos=paths[1:])
    roots, _ = pipeline.repository_roots(paths[0], paths[1:], config.load(paths[0]))
    architecture.attach(g, roots, None, None)
    items = {x["id"]: x for x in g["architecture"]["resources"]}
    # Go entry points all share the name main. Score the owning source file
    # so another service's main cannot satisfy this relationship.
    def target(node):
        if node["kind"] == "Code" and node["name"] == "main" and node["file"].endswith(".go"):
            return node["file"]
        return node["name"]

    return {(e["kind"], items[e["source"]]["name"], target(items[e["target"]])) for e in g["architecture"]["links"] if e["kind"] in sample["kinds"]}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("samples", nargs="*")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--print", action="store_true", dest="show")
    args = ap.parse_args()
    spec = json.loads((HERE / "architecture.json").read_text())
    apps = json.loads((HERE / "apps.json").read_text())["apps"]
    totals = defaultdict(lambda: [0, 0, 0])  # kind -> found and correct, found, expected
    failed = False
    for name in args.samples or spec["samples"]:
        sample = spec["samples"][name]
        root = clone(sample["app"], apps[sample["app"]]) if "app" in sample else HERE.parent
        sample = dict(sample, paths=sample.get("paths", ["."]))
        got = links(sample, root)
        if args.show:
            for link in sorted(got):
                print(json.dumps(list(link)))
            continue
        expected = {tuple(x) for x in sample["links"]}
        missed = {tuple(x["link"]): x["why"] for x in sample.get("missed", [])}
        extra = got - expected - missed.keys()
        lost = expected - got
        print(f"\n{name}  ({len(got)} links found, {len(expected) + len(missed)} in the key)")
        for kind in sorted({k for k, *_ in expected | missed.keys() | got}):
            ok = sum(x[0] == kind for x in got & (expected | missed.keys()))
            found = sum(x[0] == kind for x in got)
            want = sum(x[0] == kind for x in expected | missed.keys())
            t = totals[kind]
            t[0], t[1], t[2] = t[0] + ok, t[1] + found, t[2] + want
            print(f"  {kind:20} precision {ok}/{found}   recall {ok}/{want}")
        for x in sorted(extra):
            print(f"    NOT IN KEY  {x[0]}: {x[1]} → {x[2]}")
        for x in sorted(lost):
            print(f"    MISSING     {x[0]}: {x[1]} → {x[2]}")
        for x, why in sorted(missed.items()):
            if x in got:
                print(f"    NOW FOUND   {x[0]}: {x[1]} → {x[2]}  (move it from missed to links)")
            else:
                print(f"    known miss  {x[0]}: {x[1]} → {x[2]}  ({why})")
        failed |= bool(extra or lost)
    if args.show:
        return 0
    print("\nAll samples")
    for kind, (ok, found, want) in sorted(totals.items()):
        p = f"{100 * ok / found:.0f}%" if found else "—"
        r = f"{100 * ok / want:.0f}%" if want else "—"
        print(f"  {kind:20} precision {p:>5} ({ok}/{found})   recall {r:>5} ({ok}/{want})")
    if args.check and failed:
        print("\narchitecture bench: FAILED", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
