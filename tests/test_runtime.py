import json

from keel import runtime
from keel.analyzers import analyze_tree


def test_routes_and_runtime(tmp_path):
    d = tmp_path / "app/api/users/[id]"
    d.mkdir(parents=True)
    (d / "route.ts").write_text("export async function GET() { return 1; }")
    d = tmp_path / "pages/api/integrations"
    d.mkdir(parents=True)
    (d / "[...args].ts").write_text("function handler(){}; export default handler;")
    (tmp_path / "client.ts").write_text("function useData(){fetch('/api/integrations/demo/add');fetch('/api/users/1')}")
    graph = analyze_tree(tmp_path)
    assert sum(e["kind"] == "http" and graph["nodes"][e["target"]]["kind"] == "endpoint" for e in graph["edges"]) == 2
    g = {"nodes": list(graph["nodes"].values())}
    span = {"kind": 2, "startTimeUnixNano": "0", "endTimeUnixNano": "42000000", "attributes": [
        {"key": "http.route", "value": {"stringValue": "/api/users/:id"}},
        {"key": "http.request.method", "value": {"stringValue": "GET"}},
        {"key": "http.response.status_code", "value": {"intValue": "503"}}]}
    path = tmp_path / "trace.json"
    path.write_text(json.dumps({"resourceSpans": [{"scopeSpans": [{"spans": [span]}]}]}))
    result = runtime.summarize(g, path)["routes"][0]
    assert result["p95"] == 42 and result["errors"] == {"503": 1}
    path.write_text('{"method":"GET","route":"/api/users/:id?private","duration_ms":3,"status":200}\n{}\n')
    data = runtime.summarize(g, path)
    assert data["skipped"] == 1 and "private" not in str(data)


def test_database_attempts_require_unique_trace_ancestry_and_table(tmp_path):
    def span(trace, sid, parent, kind, **attrs):
        return dict(traceId=trace, spanId=sid, parentSpanId=parent, kind=kind, startTimeUnixNano=1, endTimeUnixNano=2,
                    attributes=[dict(key=k, value=dict(stringValue=v)) for k, v in attrs.items()])

    def write(table, sid, parent="middle", trace="a", op="UPDATE"):
        return span(trace, sid, parent, 3, **{"db.operation.name": op, "db.collection.name": table, "db.statement": "sensitive"})

    server = span("a", "req", "", 2, **{"http.route": "/buy", "http.request.method": "POST", "http.response.status_code": "200"})
    rows = [write("orders", "one"), write("orders", "two"), write("private_table", "three"), write("logs", "four"),
            write("orders", "five", trace="b"), write("orders", "six", op="SELECT"),
            write("orders", "seven", parent="loop"), span("a", "loop", "loop", 1),
            write("orders", "eight", parent="dup"), span("a", "dup", "req", 1), span("a", "dup", "req", 1),
            span("a", "middle", "req", 1), server]
    g = {"nodes": [dict(id="post", method="POST", path="/buy", kind="endpoint"), dict(id="t", kind="table", name="orders"),
                   dict(id="x", kind="table", name="logs"), dict(id="y", kind="table", name="logs")]}
    path = tmp_path / "trace.json"
    path.write_text(json.dumps({"resourceSpans": [{"scopeSpans": [{"spans": rows}]}]}))
    result = runtime.summarize(g, path)
    route = result["routes"][0]
    assert route["writeAttempts"] == {"t": 2}
    assert route["unresolvedWrites"] == 2
    assert "private_table" not in str(result) and "sensitive" not in str(result)
