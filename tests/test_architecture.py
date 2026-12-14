import json
from pathlib import Path

import pytest

from keel import architecture

FIXTURE = Path(__file__).parent / "fixtures/topology"


def analyze(*dirs, locks=None, catalog=None):
    g = {"nodes": [], "edges": []}
    architecture.attach(g, list(dirs), None, locks, catalog)
    data = g["architecture"]
    nodes = {n["id"]: n for n in data["resources"]}
    links = [(nodes[e["source"]]["name"], e["kind"], nodes[e["target"]]["name"]) for e in data["links"]]
    return data, links


def details(data):
    nodes = {n["id"]: n for n in data["resources"]}
    return {(nodes[e["source"]]["name"], e["kind"], nodes[e["target"]]["name"]): e for e in data["links"]}


def resource(data, name):
    return next(n for n in data["resources"] if n["name"] == name)


def titles(data):
    names = {n["id"]: n["name"] for n in data["resources"]}
    return {(f["kind"], names[f["resource"]]) for f in data["findings"]}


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
    assert "private-value" not in json.dumps(data) and "ignored" not in json.dumps(data["resources"])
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


def test_schema_and_event_lineage_on_the_sample():
    data, links = analyze(FIXTURE / "orders", FIXTURE / "dispatch", catalog=FIXTURE / "catalog.json")
    edges = details(data)
    # migrations apply in natural order: V10 runs after V2
    orders = resource(data, "public.orders")
    assert "legacy_code" not in orders["fields"] and orders["fields"]["customer_id"] == "BIGINT · indexed"
    assert resource(data, "public.audit_log")["dropped"] == "orders/migrations/V10__cleanup.sql:2"
    assert edges["public.refunds", "Foreign key", "public.orders"]["detail"] == "order_id → id · one-to-one"
    assert edges["public.orders", "Foreign key", "public.customers"]["detail"] == "customer_id → id · many-to-one"
    assert edges["shop.public.orders", "Consumed by", "dispatch/worker.ts"]["detail"] == "group dispatch"
    assert edges["payments", "Consumed by", "orders/events.py"]["detail"] == "group billing"
    assert edges["payments", "Dead-letters to", "payments.DLT"]["evidence"] == "Naming convention"
    assert ("invoices", "Dead-letters to", "invoices.dlx") in links
    assert edges["dispatch", "Cross-repository", "orders"]["evidence"] == "Confirmed by team"
    assert resource(data, "Order changes")["fields"]["Snapshot mode"] == "initial (default) · snapshot, then stream"
    assert titles(data) == {
        ("Foreign key without index", "public.payments"),
        ("Dead-letter never read", "payments.DLT"),
        ("No publisher", "payments"),
        ("Only in database", "public.orders"),
        ("Only in database", "public.sessions"),
        ("Not in database export", "public.payments"),
    }
    assert orders["fields"]["discount"] == "numeric · only in database" and orders["database"] == "Matches database export"
    assert data["corrections"] == {"confirmed": 1, "ignored": 0, "hidden": 0, "unmatched": []}
    ids = {f["id"] for f in data["findings"]}
    assert {"Foreign key without index:orders:public.payments:order_id", "Only in database:orders:public.orders:discount", "No publisher:-:payments"} <= ids


def test_keys_from_migrations_orm_and_alembic(tmp_path):
    (tmp_path / "migrations").mkdir()
    (tmp_path / "migrations/1_init.sql").write_text(
        "CREATE TABLE a (id int PRIMARY KEY, code text, UNIQUE (code));"
        "CREATE TABLE b (id int PRIMARY KEY, a_id int REFERENCES a(id), note text);"
        "CREATE INDEX b_a ON b (a_id);"
    )
    (tmp_path / "migrations/2_rename.sql").write_text("ALTER TABLE b RENAME COLUMN note TO body; DROP INDEX b_a; ALTER TABLE a RENAME TO accounts;")
    (tmp_path / "models.py").write_text("""class Member:
    __tablename__ = "members"
    id = Column(Integer, primary_key=True)
    team_id = Column(Integer, ForeignKey("teams.id"), index=True)
    user_id = Column(Integer, ForeignKey("users.id"), unique=True)
    org_id = Column(Integer, ForeignKey("orgs.id"))
    __table_args__ = (Index("members_org", "org_id", "id"),)
""")
    (tmp_path / "revision.py").write_text('op.create_index(op.f("ix_notes_user"), "notes", ["user_id"], unique=False)\n')
    (tmp_path / "notes.py").write_text("""class Note:
    __tablename__ = "notes"
    user_id = Column(Integer, ForeignKey("users.id"))
""")
    data, _ = analyze(tmp_path)
    edges = details(data)
    b = resource(data, "b")
    assert "body" in b["fields"] and "note" not in b["fields"]
    assert resource(data, "a")["dropped"].endswith("renamed to accounts") and "code" in resource(data, "accounts")["fields"]
    assert edges["members", "Foreign key", "users"]["detail"].endswith("one-to-one")
    assert edges["members", "Foreign key", "teams"]["detail"].endswith("many-to-one")
    # the index on b.a_id was dropped; members.org_id leads a composite index; notes.user_id has an Alembic index
    assert {name for kind, name in titles(data) if kind == "Foreign key without index"} == {"b"}


def test_messaging_lineage_and_findings(tmp_path):
    (tmp_path / "consumer.py").write_text("""from confluent_kafka import Consumer
consumer = Consumer({"group.id": "mailer", "bootstrap.servers": "kafka:9092"})
consumer.subscribe(["emails", "emails-retry"])
""")
    (tmp_path / "producer.ts").write_text("""const reader = kafka.consumer({ groupId: "audit" });
await reader.subscribe({ topics: ["audit.events"], fromBeginning: true });
await producer.send({ topic: "emails" });
await producer.send({ topic: "orphans" });
await channel.assertQueue("jobs", { deadLetterExchange: "jobs.dlx" });
""")
    data, links = analyze(tmp_path)
    edges = details(data)
    assert edges["emails", "Consumed by", "consumer.py"]["detail"] == "group mailer"
    assert edges["audit.events", "Consumed by", "producer.ts"]["detail"] == "group audit"
    assert ("emails", "Retries through", "emails-retry") in links
    assert ("jobs", "Dead-letters to", "jobs.dlx") in links
    assert resource(data, "emails-retry")["fields"]["Role"] == "Retry"
    assert titles(data) == {("No consumer", "orphans"), ("No publisher", "audit.events")}


def test_team_corrections(tmp_path):
    (tmp_path / "events.py").write_text('import kafka\nproducer.send("orphans")\nproducer.send("billing")\nconsumer.subscribe(["billing.DLQ"])\n')
    (tmp_path / "keel.json").write_text(json.dumps({"architecture": {
        "confirm": [{"from": "billing", "to": "billing.DLQ"}],
        "ignore": [{"from": "events.py", "to": "billing", "kind": "Publishes"}, "No consumer:-:orphans", {"from": "x", "to": "y"}, "missing"],
    }}))
    data, links = analyze(tmp_path)
    assert ("events.py", "Publishes", "billing") not in links
    assert details(data)["billing", "Dead-letters to", "billing.DLQ"]["evidence"] == "Naming convention"
    assert data["corrections"]["ignored"] == 1 and data["corrections"]["hidden"] == 1
    assert data["corrections"]["unmatched"] == ["billing → billing.DLQ", "x → y", "missing"]
    assert ("No consumer", "orphans") not in titles(data)


def test_schema_catalog_validation(tmp_path):
    bad = tmp_path / "catalog.json"
    bad.write_text('[{"table":"public.orders; DROP","column":"id"}]')
    with pytest.raises(RuntimeError, match="Invalid schema catalog"):
        analyze(tmp_path, catalog=bad)
