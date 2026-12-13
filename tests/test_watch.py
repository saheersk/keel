"""keel watch: parsed files are kept between runs, and a save updates the map."""

from __future__ import annotations

import json
import threading
import time

from keel import pipeline, watch
from keel.analyzers import python as py
from keel.analyzers import typescript

from .conftest import needs_node

APP = {
    "server.js": "const express = require('express'); const app = express();\nconst { list } = require('./users');\napp.get('/users', async (req, res) => res.json(await list()));\napp.listen(3000);\n",
    "users.js": "function list() { return []; }\nmodule.exports = { list };\n",
    "jobs.py": "def nightly():\n    return 1\n",
}


def write(root, files):
    for name, body in files.items():
        (root / name).write_text(body)
    return root


def names(g):
    return {n["name"] for n in g["nodes"]}


@needs_node
def test_kept_process_matches_a_fresh_run(tmp_path):
    write(tmp_path, APP)
    fresh = typescript.analyze(tmp_path)
    typescript.keep_running(True)
    try:
        first = typescript.analyze(tmp_path)
        (tmp_path / "users.js").write_text("function list() { return []; }\nfunction count() { return 0; }\nmodule.exports = { list, count };\n")
        second = typescript.analyze(tmp_path)
        (tmp_path / "users.js").unlink()
        third = typescript.analyze(tmp_path)
    finally:
        typescript.keep_running(False)
    assert json.dumps(first, sort_keys=True) == json.dumps(fresh, sort_keys=True)
    assert "count" in {n["name"] for n in second["nodes"]}
    assert not any(n["file"] == "users.js" for n in third["nodes"])  # a deleted file leaves the map


def test_python_trees_are_reused_until_the_file_changes(tmp_path):
    f = write(tmp_path, APP) / "jobs.py"
    _, a = py._parse(f)
    _, b = py._parse(f)
    assert a is b
    time.sleep(0.01)
    f.write_text("def nightly():\n    return 2\n\n\ndef weekly():\n    return 3\n")
    _, c = py._parse(f)
    assert c is not a and len(c.body) == 2


@needs_node
def test_watch_updates_the_map_on_save(tmp_path):
    repo = write(tmp_path / "app", {}) if (tmp_path / "app").mkdir() is None else None
    write(repo, APP)
    out = tmp_path / "out"
    t = threading.Thread(target=watch.run, args=(repo, out, 0), kwargs={"open_browser": False, "interval": 0.1, "rounds": 1}, daemon=True)
    t.start()
    live = out / "live.json"
    deadline = time.time() + 60
    while not live.exists() and time.time() < deadline:
        time.sleep(0.05)
    assert json.loads(live.read_text())["v"] == 1
    (repo / "users.js").write_text("function list() { return []; }\nfunction count() { return 0; }\nmodule.exports = { list, count };\n")
    t.join(60)
    assert not t.is_alive()
    assert json.loads(live.read_text())["v"] == 2
    g = json.loads((out / "graph.json").read_text())
    assert "count" in names(g) and g["meta"]["live"] is True  # the viewer polls only maps keel watch serves
    assert pipeline.CACHE_TREE and typescript._server is None  # watch cleans up after itself
