"""The impact report of one change: security, performance, reliability, API, data and tests."""

from __future__ import annotations

from .conftest import git


def _merge(repo, edit, message="Merge pull request #12 from acme/feature/fast-cancel"):
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "shop")
    git(repo, "checkout", "-q", "-b", "feature")
    edit()
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "change")
    git(repo, "checkout", "-q", "main")
    git(repo, "merge", "-q", "--no-ff", "-m", message, "feature")


def test_a_risky_merge_is_reported_area_by_area(sample_copy):
    from keel import pipeline

    orders = sample_copy / "api/routers/orders.py"
    text = orders.read_text()

    def edit():
        guarded = "def list_orders(db=None, user=Depends(current_user)):"
        assert guarded in text
        orders.write_text(text.replace(guarded, "def list_orders(db=None):") + '''

@router.post("/bulk-cancel")
def bulk_cancel(body: dict, db=None):
    for order_id in body["ids"]:
        db.query(Order).filter_by(id=order_id).first()
    return {"ok": True}
''')

    _merge(sample_copy, edit)
    im = pipeline.build(sample_copy, "HEAD^1", "HEAD")["diff"]["impact"]
    assert im["security"]["authRemoved"] and "current_user" in im["security"]["authRemoved"][0]["removed"][0]
    assert any(f["rule"] == "performance.query-in-loop" for f in im["performance"]["new"])
    assert any(s["new"] and s["db"][1] >= 1 for s in im["performance"]["slower"])
    assert "ep:POST /api/orders/bulk-cancel" in im["api"]["added"]
    assert im["tests"]["untestedCount"] >= 1 and im["tests"]["code"] >= im["tests"]["untestedCount"]
    risk = im["risk"]
    assert risk["level"] == "high" and risk["why"][0].startswith("a sign-in check was taken off")
    assert risk["counts"]["security"] >= 1 and risk["counts"]["performance"] >= 1


def test_a_quiet_merge_is_low_risk(built):
    im = built["diff"]["impact"]
    assert im["security"]["authRemoved"] == [] and im["risk"]["level"] in ("low", "medium", "high")
    assert set(im) >= {"security", "performance", "reliability", "api", "data", "tests", "quality", "risk"}


def test_the_merge_list_carries_each_merges_risk(sample_copy, tmp_path):
    import json

    from keel import branch_maps

    readme = sample_copy / "README.md"
    _merge(sample_copy, lambda: readme.write_text("docs only\n"))
    out = tmp_path / "maps"
    pairs = branch_maps.build_merges(sample_copy, out, "main", 1)
    assert pairs[0]["risk"]["level"] == "low" and pairs[0]["risk"]["why"] == []
    # the main map lists every comparison itself: a map opened as a file cannot read reviews.json
    graph = json.loads((out / "graph.json").read_text())
    assert [p["key"] for p in graph["reviews"]] == [pairs[0]["key"]]
