"""Build a local, read-only collection of branch comparisons for the viewer."""

import argparse
import hashlib
import json
from pathlib import Path

from . import git, merges, pipeline, site


def revision(repo, name):
    value = git.run(repo, "rev-parse", "--verify", "--end-of-options", name + "^{commit}")
    if not value:
        raise ValueError(f"Unknown revision: {name}")
    return value


def build_maps(repo: Path, out: Path, bases, heads):
    """Only include explicitly selected revisions. Resolve each ref once."""
    refs = {name: revision(repo, name) for name in [*bases, *heads]}
    pairs = []
    for base in dict.fromkeys(bases):
        for head in dict.fromkeys(heads):
            a, b = refs[base], refs[head]
            if a == b:
                continue
            key = hashlib.sha256(f"{a}/{b}".encode()).hexdigest()[:16]
            pairs.append(dict(base=base, head=head, before=a[:10], after=b[:10], key=key))
    if not pairs:
        raise ValueError("Choose two distinct revisions.")
    root = pipeline.build(repo, local_paths=False)
    root["reviews"] = pairs
    site.write(root, out)
    (out / "reviews.json").write_text(json.dumps(pairs, indent=1))
    for pair in pairs:
        base, head = pair["base"], pair["head"]
        result = pipeline.build(repo, base=refs[base], head=refs[head], local_paths=False)
        result["diff"].update(pair)
        result["reviews"] = pairs
        result["meta"]["branch"] = head
        site.write(result, out / "reviews" / pair["key"])
    return pairs


def _merge_label(m: dict) -> dict:
    """What a comparison built from a merge carries, so the viewer can say what came in."""
    return {k: m.get(k) for k in ("sha", "branch", "into", "pr", "title", "author", "date", "files", "added", "removed", "squash")}


def add_pair(repo: Path, out: Path, base: str, head: str, merge: dict | None = None) -> dict:
    """Build one comparison next to an existing map and list it in every map's reviews.

    Used by the local server when someone picks two branches (or one merge) in the PR map.
    """
    a, b = revision(repo, base), revision(repo, head)
    if a == b:
        raise ValueError("Those two point at the same commit: nothing changed.")
    key = hashlib.sha256(f"{a}/{b}".encode()).hexdigest()[:16]
    pair = dict(base=base, head=head, before=a[:10], after=b[:10], key=key)
    if merge:  # name the sides by commit: the merge itself says which branch came in
        pair.update(base=a[:10], head=b[:10], merge=_merge_label(merge))
    listed = out / "reviews.json"
    listed_before = json.loads(listed.read_text()) if listed.exists() else []
    pairs = [p for p in listed_before if p.get("key") != key]
    pair["risk"] = next((p["risk"] for p in listed_before if p.get("key") == key and p.get("risk")), None)
    if not (out / "reviews" / key / "graph.js").exists():
        result = pipeline.build(repo, base=a, head=b, local_paths=False)
        pair["risk"] = (result["diff"].get("impact") or {}).get("risk")  # the list shows it before the page is opened
        result["diff"].update(pair)
        m = pair.get("merge")
        result["meta"]["branch"] = (f"{m['into'] or 'merge'} ← " + (f"#{m['pr']} " if m.get("pr") else "") + (m.get("branch") or m.get("title") or b[:10])) if m else head
        result["reviews"] = [*pairs, pair]
        site.write(result, out / "reviews" / key)
    listed.write_text(json.dumps([*pairs, pair], indent=1))
    return pair


def build_merges(repo: Path, out: Path, ref: str = "HEAD", last: int = 5) -> list[dict]:
    """Map the branch, then one comparison per recent merge into it: what each merge brought in."""
    found = merges.recent(repo, ref, limit=last)
    if not found:
        raise ValueError(f"No merges found on {ref}.")
    root = pipeline.build(repo, head=None if ref == "HEAD" else ref, local_paths=False)
    out.mkdir(parents=True, exist_ok=True)
    built = [add_pair(repo, out, m["base"], m["sha"], merge=m) for m in found]
    # written last, with every comparison listed in it: a map opened as a file cannot read reviews.json
    root["reviews"] = json.loads((out / "reviews.json").read_text())
    site.write(root, out)
    return built


def add_merge(repo: Path, out: Path, sha: str, into: str = "") -> dict:
    """One merge, picked in the PR map's list (which says the branch it went into)."""
    m = merges.find(repo, sha)
    if not m:
        raise ValueError("That commit is not a merge.")
    m["into"] = m["into"] or merges.branch_name(into)
    return add_pair(repo, out, m["base"], m["sha"], merge=m)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path)
    parser.add_argument("--base", action="append", required=True)
    parser.add_argument("--head", action="append", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        build_maps(args.repo, args.out, args.base, args.head)
    except ValueError as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
