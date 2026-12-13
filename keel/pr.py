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
    lines = ["<!-- keel-impact -->", "## Keel impact",
             f"{len(diff['changed'])} changed units · {len(diff['impacted'])} upstream units · {len(diff['newMissing'])} new missing endpoints",
             f"### New findings ({len(issues)})"]
    lines += [f"- {safe(f['severity'])} · `{safe(f['rule'])}` at `{safe(f.get('file'))}:{safe(f.get('line'))}`" for f in issues[:15]]
    lines += [f"### Tests to rerun ({len(selected)})", *[f"- `{name}`" for name in selected[:20]]]
    lines.append("Static inference. Lists show up to 15 issues and 20 tests. Run keel status locally for details.")
    return "\n".join(lines)


if __name__ == "__main__":
    print(render(pipeline.build(Path(sys.argv[1]), base=sys.argv[2], head=sys.argv[3], local_paths=False)))
