"""Bounded, source-free GitHub PR summary."""

import re
import sys
from pathlib import Path

from . import pipeline, sarif


def safe(text):
    return re.sub(r"[^\w./: -]", "_", str(text))[:125]


def render(g):
    diff = g["diff"]
    tests = set(diff["changed"] + diff["impacted"])
    selected = sorted({safe(n["name"]) for n in g["nodes"] if n["kind"] == "test" and n["id"] in tests})
    issues = sarif.gate(g, "low")
    lines = [
        "<!-- keel-impact -->",
        "## Keel impact",
        f"{len(diff['changed'])} changed units · {len(diff['impacted'])} upstream units · {len(diff['newMissing'])} new missing endpoints",
        f"### New findings ({len(issues)})",
    ]
    lines += [f"- {safe(f['severity'])} · `{safe(f['rule'])}` at `{safe(f.get('file'))}:{safe(f.get('line'))}`" for f in issues[:15]]
    lines += [f"### Tests to rerun ({len(selected)})", *[f"- `{name}`" for name in selected[:20]]]
    affected = [n for n in g["nodes"] if n["id"] in tests]
    pages = [n for n in affected if n["kind"] == "page"]
    apis = [n for n in affected if n["kind"] == "endpoint"]
    reviewers = sorted({safe(n["owners"][0]["name"]) for n in affected if n.get("owners") and "@" not in n["owners"][0]["name"]})
    gaps = [n for n in apis if not n.get("tests") and n.get("change") != "removed"]
    lines += ["### Affected flows", f"{len(pages)} screens · {len(apis)} APIs · {len(gaps)} APIs without mapped tests"]
    for n in pages[:5] + sorted(apis, key=lambda n: bool(n.get("tests")))[:10]:
        tag = n.get("change") or "upstream"
        gap = " · add a regression test" if n in gaps else ""
        lines.append(f"- `{safe(n['name'])}` · {tag}{gap}")
    if reviewers:
        lines.append("Suggested reviewers from history · " + ", ".join(reviewers[:5]))
    perf = [f for f in issues if f["category"] == "performance"]
    if perf:
        lines.append(f"Benchmark before merging · {len(perf)} new performance warnings.")
    lines.append("Static inference. Lists show up to 15 issues and 20 tests. Run keel status locally for details.")
    return "\n".join(lines)


if __name__ == "__main__":
    print(render(pipeline.build(Path(sys.argv[1]), base=sys.argv[2], head=sys.argv[3], local_paths=False)))
