"""SARIF output, the --fail-on gate, the analysis cache, and the default skip of sample folders."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time

from keel import cache, pipeline, sarif

from .conftest import git, needs_node

APP = {
    "server.js": """const express = require('express'); const app = express();
app.get('/u', async (req, res) => res.json(await User.findOne({ email: req.body.email })));
app.listen(3000);""",
    "fixtures/sample.js": "const app = require('express')(); app.get('/x', (req, res) => eval(req.query.code));",
}


def write(root, files):
    for name, body in files.items():
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body)
    return root


@needs_node
def test_sarif_and_gate(tmp_path):
    g = pipeline.build(write(tmp_path, APP))
    files = {f["file"] for f in g["findings"]}
    assert "fixtures/sample.js" not in files  # sample folders are not live code
    s = sarif.render(g)
    run = s["runs"][0]
    assert s["version"] == "2.1.0" and run["tool"]["driver"]["name"] == "keel"
    nosql = [r for r in run["results"] if r["ruleId"] == "security.nosql-operator-injection"]
    assert nosql and nosql[0]["level"] == "error"
    assert nosql[0]["locations"][0]["physicalLocation"]["artifactLocation"]["uri"] == "server.js"
    rule = next(r for r in run["tool"]["driver"]["rules"] if r["id"] == "security.nosql-operator-injection")
    assert rule["properties"]["security-severity"] == "8.0"
    assert sarif.gate(g, "high") and not sarif.gate(g, None)


@needs_node
def test_fail_on_exit_code_and_only_new_findings_with_base(tmp_path):
    repo = write(tmp_path / "r", {"server.js": APP["server.js"]})
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "one")
    out = tmp_path / "out"
    keel = [sys.executable, "-m", "keel", "analyze", str(repo), "--out", str(out), "--quiet"]
    bad = subprocess.run([*keel, "--fail-on", "high", "--sarif", str(tmp_path / "k.sarif")], capture_output=True, text=True)
    assert bad.returncode == 1 and "at or above high" in bad.stderr
    assert json.loads((tmp_path / "k.sarif").read_text())["runs"][0]["results"]
    # the problem was already on main: a PR that does not add one passes
    (repo / "other.js").write_text("module.exports = () => 1;")
    ok = subprocess.run([*keel, "--base", "main", "--fail-on", "high"], capture_output=True, text=True)
    assert ok.returncode == 0, ok.stderr


@needs_node
def test_cache_reuses_unchanged_code_and_sees_edits(tmp_path, monkeypatch):
    monkeypatch.setenv("KEEL_CACHE", str(tmp_path / "cache"))
    root = write(tmp_path / "app", APP)
    first = pipeline.build(root)
    assert list((tmp_path / "cache").glob("*.json.gz"))
    t = time.perf_counter()
    again = pipeline.build(root)
    assert time.perf_counter() - t < 2
    assert {n["id"] for n in again["nodes"]} == {n["id"] for n in first["nodes"]}
    assert [f["id"] for f in again["findings"]] == [f["id"] for f in first["findings"]]
    # an edit is seen at once
    p = root / "server.js"
    p.write_text(p.read_text().replace("app.listen", "app.get('/v', (req, res) => res.send('v'));\napp.listen"))
    os.utime(p, ns=(time.time_ns() + 10**9, time.time_ns() + 10**9))
    assert "GET /v" in {n["name"] for n in pipeline.build(root)["nodes"]}
    monkeypatch.setenv("KEEL_NO_CACHE", "1")
    assert cache.get(cache.tree_key(root)) is None
