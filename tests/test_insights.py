import pytest

from keel import deployments, lineage


def test_environment_drift_is_structural(monkeypatch, tmp_path):
    def manifest(replicas):
        return f"""kind: Deployment
metadata: {{name: worker}}
spec:
  replicas: {replicas}
  template:
    metadata: {{labels: {{app: worker}}}}
    spec:
      containers: [{{name: queue, image: private-image}}]
---
kind: Service
metadata: {{name: work}}
spec:
  selector: {{app: worker}}
"""
    monkeypatch.setattr(deployments, "render", lambda chart, values, namespace: manifest(1 + len(values)))
    export = tmp_path / "actual.yaml"
    export.write_text(manifest(5))
    _, prod = deployments.environments("chart", ["prod=base", "prod=override"], [f"prod={export}"], "acme")
    assert prod["drift"] == prod["differences"] == [{"resource": "acme/Deployment/worker", "change": "replicas"}]
    assert prod["edges"] == [("acme/Service/work", "acme/Deployment/worker")]
    assert "private-image" not in str(prod)
    with pytest.raises(RuntimeError):
        deployments.environments("chart", [], ["missing=foo"], "default")


def test_cycle_and_opposite_lock_orders():
    data = dict(links=[dict(kind=kind, source=a, target=b) for kind in ("Blocked by", "Retries through") for a, b in ("ab", "ba")],
                transactions=[dict(repo="app", steps=[dict(action="Lock", table=t) for t in order]) for order in ("xy", "yx")])
    lineage.summarize(data)
    assert data["links"][0]["cycle"] and data["eventPaths"][0]["cycle"]
    assert data["transactions"][1]["opposite"] == 1


def test_removed_journey_and_new_issue():
    from keel.decisions import review

    route = dict(id="ep", kind="endpoint", name="GET /orders", path="/orders")
    old = dict(nodes=[route], edges=[], architecture={"findings": [{"id": "old"}]})
    current = dict(nodes=[], config={"watch": [{"endpoint": "/orders"}]}, diff={"changed": ["ep"]},
                   architecture={"findings": [{"id": "new"}], "journeys": [dict(endpoint="/orders", name="List", matches=0)]})
    result = review(current, old)
    assert result["journeys"][0]["state"] == "Route missing"
    assert result["introduced"] == ["new"] and result["cleared"] == ["old"]


def test_read_span_is_not_a_write_or_proof_of_cause():
    from keel import runtime

    graph = {"nodes": [dict(id="api", kind="endpoint", path="/", method="GET"), dict(id="t", kind="table", name="cart")]}
    record = dict(route="/", method="GET", duration_ms=240, status=503, db_attempts=((runtime.fingerprint("cart"), "SELECT", 180, True),))
    result = runtime.summarize_rows(graph, [record])
    assert result["operations"][0]["concurrentErrors"] == 1
    assert result["operations"][0]["p95"] == 180
    assert "writeAttempts" not in result["routes"][0]


def test_business_goals_require_explicit_assumptions():
    from keel import business

    g = dict(nodes=[dict(id="x", name="Orders", kind="endpoint")], edges=[],
             architecture=dict(journeys=[dict(name="Order", id="x")]),
             config=dict(watch=[dict(endpoint="/orders", critical=True, targetSuccessPct=99, valueUSD=50)]))
    business.attach(g)
    traffic = dict(routes=[dict(id="x", count=20, failed=2)])
    assert business.metrics(g, traffic)[0]["exposureUSD"] is None
    g["config"]["watch"][0]["lossFraction"] = .25
    business.attach(g)
    assert business.metrics(g, traffic)[0] == dict(name="Order", success=90, meets=False, exposureUSD=25)
    assert business.metrics(g, {})[0]["success"] is None
    g["config"]["watch"][0]["lossFraction"] = 2
    with pytest.raises(RuntimeError):
        business.attach(g)
