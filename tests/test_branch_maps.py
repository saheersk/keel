import json

import pytest

from keel import branch_maps
from keel.analyzers import analyze_tree

from .conftest import needs_node


def test_branch_maps_resolve_commits(sample_repo, tmp_path):
    out = tmp_path / "maps"
    pairs = branch_maps.build_maps(sample_repo, out, ["HEAD~1", "HEAD"], ["HEAD"])
    assert len(pairs) == 1
    pair = pairs[0]
    assert pair["before"] != pair["after"]
    root = json.loads((out / "graph.json").read_text())
    assert root["reviews"] == pairs
    diff = json.loads((out / "reviews" / pair["key"] / "graph.json").read_text())["diff"]
    assert diff["base"] == "HEAD~1" and diff["head"] == "HEAD"
    assert diff["changed"]


def test_invalid_comparison(sample_repo, tmp_path):
    with pytest.raises(ValueError, match="Unknown revision"):
        branch_maps.revision(sample_repo, "--invalid")
    with pytest.raises(ValueError, match="distinct"):
        branch_maps.build_maps(sample_repo, tmp_path, ["HEAD"], ["main"])


@needs_node
def test_next_handlers_and_jsx_constants(tmp_path):
    for path, text in {
        "pages/api/hello.ts": "export default function handler(req, res) { res.send(1) }",
        "app/api/books/route.ts": "export function GET() { return 1 }",
        "pages/Home.tsx": "export const ICONS = {home: <div/>}; export default function Home(){return <div/>}",
    }.items():
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
    nodes = analyze_tree(tmp_path)["nodes"]
    for key in ["pages/api/hello.ts#handler", "app/api/books/route.ts#GET"]:
        handler = nodes["ts:" + key]
        assert handler["kind"] == "handler" and handler["layer"] == 3
    assert nodes["ts:pages/Home.tsx#ICONS"]["kind"] == "component"
    assert nodes["ts:pages/Home.tsx#Home"]["kind"] == "page"


def test_branches_command(sample_repo, tmp_path, capsys):
    from keel import cli

    out = tmp_path / "maps"
    cli.main(["branches", str(sample_repo), "--base", "HEAD~1", "--head", "HEAD", "--out", str(out)])
    assert "HEAD~1 → HEAD" in capsys.readouterr().out
    assert json.loads((out / "graph.json").read_text())["reviews"]
    with pytest.raises(SystemExit, match="Unknown revision"):
        cli.main(["branches", str(sample_repo), "--base", "nope", "--head", "HEAD", "--out", str(out)])
