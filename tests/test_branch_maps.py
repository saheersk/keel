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


def test_add_pair_lists_it_and_records_before_after(sample_repo, tmp_path):
    out = tmp_path / "maps"
    pair = branch_maps.add_pair(sample_repo, out, "HEAD~1", "HEAD")
    assert json.loads((out / "reviews.json").read_text()) == [pair]
    diff = json.loads((out / "reviews" / pair["key"] / "graph.json").read_text())["diff"]
    assert set(diff["totals"]) == {"before", "after"} and diff["totals"]["after"]["units"]
    assert isinstance(diff["fixedFindings"], list)
    assert branch_maps.add_pair(sample_repo, out, "HEAD~1", "HEAD") == pair  # built once, listed once
    assert len(json.loads((out / "reviews.json").read_text())) == 1
    with pytest.raises(ValueError, match="same commit"):
        branch_maps.add_pair(sample_repo, out, "HEAD", "HEAD")


def test_server_compares_branches_for_local_pages_only(sample_repo, tmp_path):
    import http.client

    from keel import site

    out = tmp_path / "maps"
    out.mkdir()
    server = site.start(out, 0, False, sample_repo)
    port = server.server_address[1]
    try:
        def ask(method, path, body=None, headers=None):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
            c.request(method, path, body=body, headers={"Content-Type": "application/json", **(headers or {})})
            r = c.getresponse()
            return r.status, json.loads(r.read() or b"null")

        status, refs = ask("GET", "/__keel/refs")
        assert status == 200 and refs["branches"]
        assert ask("GET", "/__keel/refs", headers={"Origin": "https://evil.example"})[0] == 403
        assert ask("POST", "/__keel/compare", json.dumps({"base": "--help", "head": "HEAD"}))[0] == 400
        import threading
        import time
        seen, result = [], {}
        job = threading.Thread(target=lambda: result.update(r=ask("POST", "/__keel/compare", json.dumps({"base": "HEAD~1", "head": "HEAD"}))))
        job.start()
        while job.is_alive():
            seen.append(ask("GET", "/__keel/compare/status")[1])
            time.sleep(0.01)
        status, pair = result["r"]
        assert status == 200 and (out / "reviews" / pair["key"] / "index.html").exists()
        assert any(s.get("busy") and s.get("text") for s in seen), seen  # the picker can show each stage
        assert ask("GET", "/__keel/compare/status")[1] == {"busy": False}
    finally:
        server.shutdown()


def test_static_server_has_no_compare(tmp_path):
    import http.client

    from keel import site

    server = site.start(tmp_path, 0, False)
    try:
        c = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=10)
        c.request("GET", "/__keel/refs")
        assert c.getresponse().status == 404
    finally:
        server.shutdown()
