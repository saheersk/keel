from keel.analyzers import analyze_tree


def test_go_to_spring(tmp_path):
    (tmp_path / "catalog").mkdir()
    (tmp_path / "catalog/Items.java").write_text("""
@RestController @RequestMapping("/api") class Items {
  @GetMapping("/items/{id}") public void show() { lookup(); }
  private void lookup() {}
}""")
    (tmp_path / "gateway").mkdir()
    (tmp_path / "gateway/main.go").write_text("""package main
func main(){ http.HandleFunc("GET /view", view) }
func view(){ http.Get("http://catalog/api/items/123") }
""")
    g = analyze_tree(tmp_path)
    links = {(g["nodes"][e["source"]]["name"], e["kind"], g["nodes"][e["target"]]["name"]) for e in g["edges"]}
    assert ("GET /view", "handles", "view") in links
    assert ("view", "http", "GET /api/items/{id}") in links
    assert ("show", "calls", "lookup") in links


def test_explicit_owner(sample_repo):
    import json

    from keel import pipeline
    g = pipeline.build(sample_repo)
    issue = g["findings"][0]
    (sample_repo / "keel.json").write_text(json.dumps({"owners": {issue["id"]: "Orders"}}))
    current = pipeline.build(sample_repo)
    assert next(f for f in current["findings"] if f["id"] == issue["id"])["owner"] == "Orders"
