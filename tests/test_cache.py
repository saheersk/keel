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
