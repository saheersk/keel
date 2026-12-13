"""End to end over a real git repository: change impact, the brief, the report and privacy."""

import json

from keel import pipeline, report

from .conftest import needs_node


def test_change_impact(built):
    d = built["diff"]
    assert "py:api.routers.orders.create_order" in d["changed"]
    assert "ep:POST /api/orders" in d["changed"] + d["impacted"]  # an endpoint changes with its handler
    assert "ts:web/src/lib/useOrders.ts#placeOrder" in d["impacted"]  # the app code that calls it
    assert "test:test_orders.test_create_order" in d["impacted"]  # the tests to re-run
    assert d["base"] == "HEAD~1" and d["head"] == "HEAD"


@needs_node
def test_new_missing_endpoint_is_reported(built):
    assert built["diff"]["newMissing"] == ["missing:POST /api/orders/{}/archive"]


def test_brief_is_short_points(built):
    keys = [b["key"] for b in built["brief"]]
    assert keys[0] == "change" and "overview" in keys and "tests" in keys
    for b in built["brief"]:
        assert b["summary"] and all(len(p) < 400 for p in b["points"])


def test_portable_build_leaves_out_local_paths(sample_repo):
    g = pipeline.build(sample_repo, local_paths=False)
    assert g["meta"]["repo"] is None
    assert str(sample_repo) not in json.dumps(g)


def test_owners_are_names_never_emails(built):
    text = json.dumps(built)
    assert "Test Author" in text and "author@example.invalid" not in text


def test_report_sections(built):
    md = report.render(built)
    for heading in ("In plain words", "Test coverage"):
        assert heading in md


def test_brief_for_a_library_has_no_api_talk(tmp_path):
    (tmp_path / "lib.py").write_text("def add(a, b):\n    return a + b\n")
    g = pipeline.build(tmp_path)
    overview = g["brief"][0]
    assert "library" in overview["summary"] and not any(b["key"] == "flows" for b in g["brief"])
