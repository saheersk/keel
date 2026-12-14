import json
from pathlib import Path

import pytest

from keel import architecture

FIXTURE = Path(__file__).parent / "fixtures/topology"


def analyze(*dirs, locks=None):
    g = {"nodes": [], "edges": []}
    architecture.attach(g, list(dirs), None, locks)
    data = g["architecture"]
    nodes = {n["id"]: n for n in data["resources"]}
    links = [(nodes[e["source"]]["name"], e["kind"], nodes[e["target"]]["name"]) for e in data["links"]]
    return data, links


def test_orders_across_repositories():
    data, links = analyze(FIXTURE / "orders", FIXTURE / "dispatch", locks=FIXTURE / "locks.json")
    assert not data["warnings"]
    assert ("public.orders", "Foreign key", "public.customers") in links
    assert ("public.customers", "Query join", "public.orders") in links
    assert ("orders/schema.sql", "Lock request", "public.orders") in links
    assert ("101", "Blocked by", "202") in links
    assert ("public.orders", "Captures changes", "Order changes") in links
    assert ("Order changes", "Publishes changes", "shop.public.orders") in links
    assert ("shop.public.orders", "Consumed by", "dispatch/worker.ts") in links
    assert ("orders", "Cross-repository", "dispatch") in links
    assert ("dispatch", "Cross-repository", "orders") in links
    assert ("dispatch/worker.ts", "Calls", "listOrders.query") in links
    assert ("dispatch/orders.graphql", "Calls", "Query.orders") in links
    assert ("default/store", "Selects workloads", "default/checkout") in links
    assert ("checkout", "Builds from", "Dockerfile") in links
    assert ("terraform_data.app", "Resource reference", "terraform_data.network") in links
    assert ("Prepare application", "Runs role", "checkout") in links
    assert any(n["name"] == "shop.Orders/GetOrder" for n in data["resources"])


def test_exclusions_and_projection(tmp_path):
    for d in ["legacy", "vendor", "omitted"]:
        (tmp_path / d).mkdir()
        (tmp_path / d / "ddl.sql").write_text("CREATE TABLE ignored(id int)")
    (tmp_path / "keel.json").write_text('{"exclude":["omitted/"]}')
    (tmp_path / "compose.yaml").write_text("services: {api: {environment: {PASSWORD: private-value}}}")
    (tmp_path / "broken.graphql").write_text("type Query {")
    (tmp_path / "schema.sql").write_text("CREATE TABLE t(a text DEFAULT 'private-value'); ALTER TABLE t ADD FOREIGN KEY (a) REFERENCES t(a);")
    data, links = analyze(tmp_path)
    assert data["warnings"] == ["broken.graphql"]
    assert "private-value" not in json.dumps(data) and "ignored" not in json.dumps(data)
    assert ("t", "Foreign key", "t") in links


def test_database_snapshot_validation(tmp_path):
    bad = tmp_path / "waits.json"
    bad.write_text('[{"repo":"unknown","wait_ms":-1}]')
    with pytest.raises(RuntimeError, match="Invalid lock snapshot"):
        analyze(tmp_path, locks=bad)


def test_events_and_orm(tmp_path):
    (tmp_path / "app.py").write_text("""from kafka import KafkaProducer
class Invoice:
    __tablename__ = "invoices"
    customer_id = Column(Integer, ForeignKey("users.id"))
def publish():
    producer.send("shipments")
    channel.basic_publish(exchange="", routing_key="jobs")
    channel.basic_consume(queue="jobs")
""")
    _, links = analyze(tmp_path)
    assert ("invoices", "Foreign key", "users") in links
    assert ("app.py", "Publishes", "shipments") in links
    assert ("jobs", "Consumed by", "app.py") in links


def test_factory_keys_and_compose_environments(tmp_path):
    (tmp_path / "models.py").write_text("""def _org():
    return mapped_column(ForeignKey("orgs.id"))
class User:
    __tablename__ = "users"
    org_id = _org()
""")
    for name in ("dev", "prod"):
        (tmp_path / f"compose.{name}.yaml").write_text("services: {api: {depends_on: [db]}, db: {}}")
    data, links = analyze(tmp_path)
    assert ("users", "Foreign key", "orgs") in links
    assert sum(n["kind"] == "Compose" for n in data["resources"]) == 4
    assert links.count(("api", "Depends on", "db")) == 2


def test_journeys_preserve_ambiguity_and_ignore_deleted_edges():
    from keel.journeys import summarize

    nodes = [dict(id=repo, name="POST /join", repo=repo, kind="endpoint", path="/join") for repo in ("us", "uk")]
    nodes.extend(dict(id=i, kind=k) for i, k in [("handler", "handler"), ("table", "table"), ("old", "table")])
    edges = [
        dict(source="us", target="handler", kind="handles"),
        dict(source="handler", target="handler", kind="calls"),
        dict(source="handler", target="table", kind="writes"),
        dict(source="handler", target="old", kind="writes", change="removed"),
    ]
    result = summarize(dict(nodes=nodes, edges=edges, config={"watch": [{"endpoint": "/join"}, {"endpoint": "/join", "repo": "us"}, {"endpoint": "/unknown"}]}))
    assert result[0]["matches"] == 2 and "id" not in result[0]
    assert result[1]["tables"] == ["table"]
    assert result[2]["matches"] == 0
