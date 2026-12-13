from keel.analyzers import python as py_analyzer

from .conftest import SAMPLE, needs_node


def kinds(analysis):
    return {n["id"]: n["kind"] for n in analysis["nodes"].values()}


def edge(analysis, kind, source, target):
    return any(e["kind"] == kind and e["source"] == source and e["target"] == target for e in analysis["edges"])


def test_routes_get_router_prefixes(analysis):
    k = kinds(analysis)
    assert k["ep:GET /api/orders"] == "endpoint"
    assert k["ep:GET /api/orders/{order_id}/owners"] == "endpoint"
    assert k["ep:GET /health"] == "endpoint"


def test_handlers_dependencies_tables_jobs_externals(analysis):
    assert edge(analysis, "handles", "ep:POST /api/orders", "py:api.routers.orders.create_order")
    assert edge(analysis, "depends", "py:api.routers.orders.list_orders", "py:api.deps.current_user")
    assert edge(analysis, "reads", "py:api.routers.orders.list_orders", "table:orders")
    assert edge(analysis, "writes", "py:api.routers.orders.create_order", "table:orders")
    assert edge(analysis, "enqueues", "py:api.routers.orders.create_order", "job:send_receipt")
    assert edge(analysis, "external", "py:api.mailer.send_receipt", "ext:SMTP email")


def test_tests_link_to_the_endpoints_they_call(analysis):
    assert edge(analysis, "tests", "test:test_orders.test_list_orders", "ep:GET /api/orders")


def test_every_node_has_a_floor(analysis):
    assert all(isinstance(n.get("layer"), int) for n in analysis["nodes"].values())


def test_syntax_errors_are_reported_not_skipped(tmp_path):
    (tmp_path / "ok.py").write_text("def fine():\n    return 1\n")
    (tmp_path / "broken.py").write_text("def broken(:\n")
    out = py_analyzer.analyze(tmp_path)
    assert [e["file"] for e in out["parseErrors"]] == ["broken.py"]
    assert any(n["name"].endswith("fine") for n in out["nodes"])


@needs_node
def test_frontend_screens_and_api_calls(analysis):
    k = kinds(analysis)
    assert k["ts:web/src/pages/Orders.tsx#Orders"] == "page"
    assert k["ts:web/src/lib/useOrders.ts#useOrders"] == "hook"
    assert edge(analysis, "renders", "ts:web/src/pages/Orders.tsx#Orders", "ts:web/src/components/OrderList.tsx#OrderList")
    assert edge(analysis, "http", "ts:web/src/lib/useOrders.ts#useOrders", "ep:GET /api/orders")


@needs_node
def test_call_to_unknown_endpoint_is_flagged(analysis):
    assert kinds(analysis)["missing:POST /api/orders/{}/archive"] == "missing_endpoint"


def test_sample_is_where_tests_expect_it():
    assert (SAMPLE / "api" / "main.py").exists()
