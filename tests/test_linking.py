from keel import linking


def ep(method, path):
    return {"id": f"ep:{method} {path}", "kind": "endpoint", "method": method, "path": path}


def test_segments_drop_query_and_empty_parts():
    assert linking.segments("/api/orders/?page=2") == ["api", "orders"]


def test_params_match_any_value():
    assert linking.segments_match(["api", "orders", "{}"], ["api", "orders", "{order_id}"])
    assert not linking.segments_match(["api", "orders"], ["api", "orders", "{order_id}"])


def test_find_endpoint_prefers_literal_over_param():
    eps = [ep("GET", "/api/orders/{order_id}"), ep("GET", "/api/orders/recent")]
    assert linking.find_endpoint("GET", "/api/orders/recent", eps)["path"] == "/api/orders/recent"
    assert linking.find_endpoint("GET", "/api/orders/{}", eps)["path"] == "/api/orders/{order_id}"


def test_find_endpoint_respects_method():
    assert linking.find_endpoint("POST", "/api/orders/recent", [ep("GET", "/api/orders/recent")]) is None


def test_link_http_creates_missing_endpoint():
    nodes = {"ts:a": {"id": "ts:a", "kind": "function"}}
    edges = []
    linking.link_http(nodes, edges, [{"source": "ts:a", "method": "POST", "path": "/api/nowhere", "line": 3}])
    missing = [n for n in nodes.values() if n["kind"] == "missing_endpoint"]
    assert len(missing) == 1 and edges[0]["target"] == missing[0]["id"]
