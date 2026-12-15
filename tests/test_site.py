from keel import site


def test_site_writes_viewer_and_data(built, tmp_path):
    site.write(built, tmp_path / "out")
    assert (tmp_path / "out" / "index.html").exists()
    data = (tmp_path / "out" / "graph.js").read_text()
    assert data.startswith("window.KEEL")


def test_big_map_loads_light_and_unpacks_the_same(tmp_path, monkeypatch):
    """Over site.BIG units, source moves to code/ chunks and edges are packed; the page must see the same graph."""
    import json
    import shutil
    import subprocess

    import pytest

    monkeypatch.setattr(site, "BIG", 10)
    monkeypatch.setattr(site, "CHUNK", 7)
    nodes = [{"id": f"js:a/f{i}.js#{i}", "name": f"f{i}", "kind": "function", "file": f"a/f{i}.js", "line": 1, "code": f"function f{i}() {{}}"} for i in range(30)]
    edges = [{"source": nodes[i]["id"], "target": nodes[i + 1]["id"], "kind": "calls", "line": i + 1} for i in range(29)]
    edges.append({"source": nodes[0]["id"], "target": "outside:thing", "kind": "external"})
    g = {"meta": {"name": "big"}, "nodes": nodes, "edges": edges, "findings": []}
    out = tmp_path / "out"
    site.write(g, out)
    js = (out / "graph.js").read_text()
    assert "function f3()" not in js  # code is not in the first load
    assert len(list((out / "code").glob("c*.js"))) == 5
    assert json.loads((out / "graph.json").read_text())["edges"] == edges  # tools still get the full shape
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    run = "var window={};" + js + "process.stdout.write(JSON.stringify({e:window.KEEL.edges,cc:window.KEEL.nodes.map(n=>n.cc)}))"
    got = json.loads(subprocess.run([node, "-e", run], capture_output=True, text=True, check=True).stdout)
    assert got["e"] == edges
    assert all(c is not None for c in got["cc"])


def test_bind_host_defaults_to_loopback_and_accepts_a_container_address(monkeypatch):
    import pytest

    from keel import site
    monkeypatch.delenv("KEEL_HOST", raising=False)
    assert site.bind_host() == "127.0.0.1"
    monkeypatch.setenv("KEEL_HOST", "0.0.0.0")
    assert site.bind_host() == "0.0.0.0"
    monkeypatch.setenv("KEEL_HOST", "example.invalid")
    with pytest.raises(SystemExit, match="KEEL_HOST"):
        site.bind_host()


def test_container_server_still_refuses_git_requests_from_other_hosts(built, tmp_path, monkeypatch):
    import http.client
    import json

    from keel import site
    monkeypatch.setenv("KEEL_HOST", "0.0.0.0")
    out = tmp_path / "map"
    site.write(built, out)
    server = site.start(out, 0, open_browser=True, repo=tmp_path)
    try:
        port = server.server_address[1]
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/index.html")
        assert conn.getresponse().status == 200
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/__keel/refs", headers={"Host": "keel.example:80"})
        response = conn.getresponse()
        assert response.status == 403 and json.loads(response.read())["error"] == "local requests only"
    finally:
        server.shutdown()
