from tests.conftest import needs_node


@needs_node
def test_failed_typescript_step_is_not_cached(sample_copy, monkeypatch):
    """A run without Node maps no screens; once Node works again the screens must come back, not a cached blank."""
    from keel import pipeline
    from keel.analyzers import typescript
    working = typescript.node_binary
    monkeypatch.delenv("KEEL_NO_CACHE", raising=False)
    monkeypatch.setattr(typescript, "node_binary", lambda: None)
    blank = pipeline.analyze_ref(sample_copy, None)
    assert blank["_cacheKey"] is None
    assert not [n for n in blank["nodes"].values() if n["kind"] == "page"]
    monkeypatch.setattr(typescript, "node_binary", working)
    mapped = pipeline.analyze_ref(sample_copy, None)
    assert [n for n in mapped["nodes"].values() if n["kind"] == "page"]
    assert mapped["_cacheKey"]
    assert pipeline.analyze_ref(sample_copy, None)["_cacheKey"] == mapped["_cacheKey"]  # a good run is cached


def test_missing_node_is_explained_in_the_map(sample_repo, monkeypatch):
    """The map says why screens are missing, the brief does not call it an API-only repo, and REPORT.md repeats it."""
    from keel import pipeline, report
    from keel.analyzers import typescript
    monkeypatch.setattr(typescript, "node_binary", lambda: None)
    g = pipeline.build(sample_repo)
    assert g["notices"] == [typescript.NO_NODE]
    overview = next(s for s in g["brief"] if s["key"] == "overview")
    assert overview["title"] == "Partial map"
    assert "Partial map" in report.render(g)


def test_python_only_repo_needs_no_node(tmp_path, monkeypatch):
    """No TypeScript or JavaScript: Node is not needed, nothing is reported and the result is cached."""
    from keel import pipeline
    from keel.analyzers import typescript
    (tmp_path / "app.py").write_text("def main():\n    return 1\n")
    monkeypatch.delenv("KEEL_NO_CACHE", raising=False)
    monkeypatch.setattr(typescript, "node_binary", lambda: None)
    raw = pipeline.analyze_ref(tmp_path, None)
    assert raw["notices"] == [] and raw["_cacheKey"]
