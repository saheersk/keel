"""Check whole dependency sets in pinned public Compose files, without running any workloads."""
import argparse
import json
import re
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from keel import architecture  # noqa: E402


def check(row, cache):
    repo, ref, path = row["repo"], row["commit"], row["path"]
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or not re.fullmatch("[a-f0-9]{40}", ref) or ".." in Path(path).parts:
        raise ValueError("Invalid sample")
    file = cache / f"{ref}.yaml"
    if not file.exists():
        with urlopen(f"https://raw.githubusercontent.com/{repo}/{ref}/{quote(path)}", timeout=30) as response:
            file.write_bytes(response.read(2_000_001))
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / Path(path).name).write_bytes(file.read_bytes())
        graph = {"nodes": [], "edges": []}
        architecture.attach(graph, [root], None, None)
        data = graph["architecture"]
        names = {n["id"]: n["name"] for n in data["resources"]}
        got = {(names[e["source"]], names[e["target"]]) for e in data["links"] if e["kind"] == "Depends on"}
    expected = {(a, b) for a, deps in row["expected"].items() for b in deps}
    print(repo, len(got & expected), "matched", sorted(expected - got), "missing", sorted(got - expected), "extra")
    return len(got & expected), len(expected), len(got)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, default=HERE / ".repos" / "compose")
    cache = parser.parse_args().cache
    cache.mkdir(parents=True, exist_ok=True)
    rows = json.loads((HERE / "compose.json").read_text())
    scores = [check(row, cache) for row in rows]
    hits, total, found = map(sum, zip(*scores, strict=True))
    print(f"{len(rows)} manifests, precision {hits}/{found}, recall {hits}/{total}")
    return int(hits != total or hits != found)


if __name__ == "__main__":
    sys.exit(main())
