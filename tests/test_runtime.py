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
