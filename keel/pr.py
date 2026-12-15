"""Bounded, source-free PR summary."""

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
    ch = (g.get("architecture") or {}).get("changes")
    review = (g.get("architecture") or {}).get("review")
    if review:
        lines += ["### Architecture review", f"{len(review['introduced'])} newly visible findings · {len(review['cleared'])} cleared · {len(review['journeys'])} watched flows affected"]
        for item in review["journeys"][:10]:
            added = len(set(item["after"]) - set(item["before"]))
            removed = len(set(item["before"]) - set(item["after"]))
            checks = ", ".join(safe(t) for t in item["tests"][:3]) or "verify coverage"
            lines.append(f"- {safe(item['name'])} · {item['state']} · write targets +{added} / -{removed} · {checks}")
        new = set(review["introduced"])
        for finding in [f for f in g["architecture"]["findings"] if f["id"] in new][:10]:
            lines.append(f"- Review {safe(finding['title'])} in `{safe(finding['file'])}`")
    if ch and ch["checks"]:
        c = ch["counts"]
        lines.append(f"### Contract and schema changes ({c['breaking']} breaking · {c['risky']} risky)")
        for x in ch["checks"][:15]:
            used = ", ".join(f"`{safe(u['name'])}`" for u in x["consumers"][:3])
            lines.append(f"- {x['level']} · {safe(x['title'])} · `{safe(x['name'])}`" + (f" · `{safe(x['id'].rsplit(':', 1)[-1])}`" if x["id"].rsplit(":", 1)[-1] != x["name"] else "")
                         + (f" · used by {used}" if used else " · no consumer in the mapped repositories") + (f" · {len(x['tests'])} tests" if x["tests"] else ""))
        lines.append("Clients and services outside the mapped repositories are not visible here.")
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


def main(argv):
    """python -m keel.pr REPO BASE HEAD [--fail-on breaking|risky --gate FILE]: the comment on stdout, the count of failing changes in FILE."""
    repo, base, head = Path(argv[0]), argv[1], argv[2]
    opts = dict(zip(argv[3::2], argv[4::2], strict=False))
    g = pipeline.build(repo, base=base, head=head, local_paths=False)
    try:
        from . import architecture
        architecture.attach(g, [repo.resolve()], head, None, base=base)
    except RuntimeError:
        if opts.get("--fail-on"):
            raise  # the gate needs the architecture packages
    report = render(g)
    print(report)
    if opts.get("--gate"):
        from . import changes
        failing = changes.gate(g, opts["--fail-on"]) if opts.get("--fail-on") in {"breaking", "risky"} else []
        Path(opts["--gate"]).write_text(str(len(failing)))
    return report


if __name__ == "__main__":
    main(sys.argv[1:])
