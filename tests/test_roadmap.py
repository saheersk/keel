import json

import pytest

from keel import linking, pipeline, planning, pr, runtime, team


def graph():
    return {"nodes": [dict(kind="endpoint", id="orders", method="GET", path="/orders", server="app")], "config": {"capacity": {}}}


def test_route_alias_and_ambiguous_services():
    eps = graph()["nodes"]
    assert linking.find_endpoint("GET", "/api/orders", eps)["id"] == "orders"
    eps.append(dict(eps[0], id="other", server="other"))
    choices = []
    assert linking.find_endpoint("GET", "/orders", eps, choices) is None
    assert set(choices) == {"orders", "other"}


def test_trace_replay_limits_and_privacy():
    event = dict(route="/orders?private", method="GET", duration_ms=50, trace="private", status=503)
    result = runtime.summarize_rows(graph(), [event, dict(event, status=200, start=1000000), dict(event, start="bad")])
    assert result["skipped"] == 1
    assert result["replay"][0][1]["start"] == 1
    assert result["routes"][0]["failed"] == 1
    assert "private" not in json.dumps(result)


def test_action_assignment_survives_moved_lines(tmp_path):
    issue = dict(id="a", node="x", rule="sample", line=3)
    g = dict(findings=[issue])
    team.reconcile(g, tmp_path)
    key = issue["fingerprint"]
    (tmp_path / "keel-actions.json").write_text(json.dumps({key: dict(owner="Orders", state="Review")}))
    issue["line"] = 60
    team.reconcile(g, tmp_path)
    assert issue["owner"] == "Orders" and g["actions"][key]["state"] == "Review"


def test_import_manifest_and_measurements(tmp_path):
    manifest = tmp_path / "infra.yaml"
    manifest.write_text("""services:
  worker: {cpus: 2, environment: [private]}
---
kind: Deployment
metadata: {name: orders}
spec:
  replicas: 3
  template:
    spec:
      containers:
      - name: api
        resources: {limits: {cpu: 500m, memory: 512Mi}}
""")
    g = graph()
    data = tmp_path / "curve.json"
    point = dict(id="orders", profile="infra/orders/api", rps=20, p95=60, failureRate=0)
    data.write_text(json.dumps([point, dict(point, rps=10)]))
    planning.attach(g, manifest, data)
    assert "private" not in json.dumps(g)
    assert g["config"]["capacity"]["profiles"]["infra/orders/api"]["cores"] == 1.5
    assert g["calibration"]["orders"]["infra/orders/api"][0]["rps"] == 10
    for wrong in [point, dict(point, rps=1, failureRate=2), dict(point, id="foreign")]:
        data.write_text(json.dumps([point, wrong]))
        with pytest.raises(RuntimeError):
            planning.attach(g, None, data)


def test_review_context(sample_repo):
    g = pipeline.build(sample_repo, base="HEAD~1")
    assert "APIs without mapped tests" in pr.render(g)
    assert g["mapping"]["total"] >= g["mapping"]["linked"]


def test_middleware_array(tmp_path):
    (tmp_path / "app.ts").write_text("""
import express from 'express';
const app = express();
function requireAuth(req,res,next){ next(); }
const guard = requireAuth;
const middleware = [guard];
function orders(req,res){ res.json([]); }
app.get('/orders', ...middleware, orders);
""")
    g = pipeline.build(tmp_path)
    assert g["mapping"]["total"] == 1
    assert not any(f["rule"] == "security.no-auth-check" for f in g["findings"])
