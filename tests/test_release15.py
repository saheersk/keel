from keel import identity, pipeline, pr


def test_shift_and_duplicate():
    old = dict(id="a", rule="readability", node="fn", line=5, tech="`call(x)`")
    moved = dict(old, id="b", line=32)
    copy = dict(old, id="c", line=43)
    assert identity.introduced([old], [moved, copy]) == ["c"]
    assert identity.introduced([old], [dict(moved, tech="`call(y)`")]) == ["b"]


def test_summary(sample_repo):
    g = pipeline.build(sample_repo, base="HEAD~1", head="HEAD")
    assert pr.render(g).startswith("<!-- keel-impact -->")
    assert "Tests to rerun" in pr.render(g)
    assert "@" not in pr.safe("@actor\n`")


def test_localhost():
    from keel.analyzers import finish

    data = {"nodes": {"x": {"kind": "external", "name": "localhost:9000"}}, "http": [], "edges": [], "tests": []}
    assert not finish(data)["nodes"]
