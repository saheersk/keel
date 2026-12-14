"""Build a local, read-only collection of branch comparisons for the viewer."""

import argparse
import hashlib
from pathlib import Path

from . import git, pipeline, site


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
    for pair in pairs:
        base, head = pair["base"], pair["head"]
        result = pipeline.build(repo, base=refs[base], head=refs[head], local_paths=False)
        result["diff"].update(pair)
        result["reviews"] = pairs
        result["meta"]["branch"] = head
        site.write(result, out / "reviews" / pair["key"])
    return pairs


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
