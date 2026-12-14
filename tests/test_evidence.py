from keel import runtime


def test_trace_groups_and_privacy():
    graph = {"nodes": [dict(kind="endpoint", id="x", method="GET", path="/cart")]}
    rows = [dict(method="GET", route="/cart?private", status=code, trace=f"private{i}", duration_ms=5)
            for i, code in enumerate([200] * 14 + [503] * 22)]
    result = runtime.summarize_rows(graph, rows)
    assert len(result["successful"]) == 10
    assert len(result["replay"]) == 20
    assert result["routes"][0]["failed"] == 22
    assert "private" not in str(result)


def test_snapshot_excludes_deleted_links():
    graph = dict(meta={"layers": ["UI", "API"]}, findings=[],
                 nodes=[dict(id="a", kind="page", layer=0),
                        dict(id="b", kind="endpoint", layer=1, change="removed")],
                 edges=[dict(source="a", target="b")])
    point = runtime.snapshot(graph, "v1")
    assert point["links"] == 0
    assert point["layers"] == [1, 0]
