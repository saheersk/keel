"""Recent merges into a branch, and comparisons built from one merge."""

from __future__ import annotations

import json

import pytest

from keel import merges

from .conftest import git


@pytest.mark.parametrize(("subject", "body", "want"), [
    ("Merge pull request #12 from acme/feature/call-recording", "Limit call recordings to 50 MB\n", {"pr": 12, "branch": "feature/call-recording", "title": "Limit call recordings to 50 MB"}),
    ("Merge branch 'feature/x' into 'UAT_V1'", "", {"pr": None, "branch": "feature/x", "into": "UAT_V1"}),
    ("Merge remote-tracking branch 'origin/hotfix'", "", {"branch": "hotfix"}),
    ("Merged in feature/login (pull request #7)", "Approved-by: A", {"pr": 7, "branch": "feature/login"}),
    ("Merged PR 431: Cache the price list", "", {"pr": 431, "title": "Cache the price list"}),
    ("Add rate limits to the OTP endpoint (#88)", "", {"pr": 88, "title": "Add rate limits to the OTP endpoint", "squash": True}),
])
def test_merge_messages_say_which_branch_came_in(subject, body, want):
    got = merges.describe(subject, body)
    assert {k: got.get(k) for k in want} == want


def test_ordinary_commits_are_not_merges():
    assert merges.describe("Fix the typo in the README", "") is None


def test_branch_names_from_the_viewer_are_checked():
    assert merges.branch_name("origin/UAT_V1-split/BE-11042") == "UAT_V1-split/BE-11042"
    assert merges.branch_name("--output=/tmp/x") == ""
    assert merges.branch_name("main; rm -rf /") == ""


@pytest.fixture
def merged_repo(sample_repo):
    """sample_repo plus a feature branch merged into main with a merge commit."""
    git(sample_repo, "checkout", "-q", "-b", "feature/receipts", "HEAD~1")
    orders = sample_repo / "api/routers/orders.py"
    orders.write_text(orders.read_text() + "\n\ndef receipt_total(order):\n    return order\n")
    git(sample_repo, "commit", "-qam", "receipts")
    git(sample_repo, "checkout", "-q", "main")
    git(sample_repo, "merge", "-q", "--no-ff", "--no-edit", "-m", "Merge pull request #5 from acme/feature/receipts", "-m", "Show receipt totals", "feature/receipts")
    return sample_repo


def test_recent_lists_merges_newest_first_with_their_size(merged_repo):
    found = merges.recent(merged_repo)
    assert len(found) == 1
    m = found[0]
    assert (m["pr"], m["branch"], m["into"], m["title"]) == (5, "feature/receipts", "main", "Show receipt totals")
    assert m["files"] == 1 and m["added"] >= 3
    assert m["base"] == git(merged_repo, "rev-parse", "HEAD^1") and m["key"] == merges.key(m["base"], m["sha"])
    assert merges.recent(merged_repo, "--all") == []


def test_a_map_lists_its_branch_merges(merged_repo):
    from keel import pipeline

    g = pipeline.build(merged_repo)
    assert [m["pr"] for m in g["merges"]] == [5]


def test_merges_command_maps_what_each_merge_brought_in(merged_repo, tmp_path):
    from keel import branch_maps

    out = tmp_path / "maps"
    pairs = branch_maps.build_merges(merged_repo, out, "main", 3)
    assert len(pairs) == 1 and pairs[0]["merge"]["branch"] == "feature/receipts"
    page = out / "reviews" / pairs[0]["key"]
    graph = json.loads((page / "graph.json").read_text())
    assert graph["diff"]["merge"]["pr"] == 5
    assert graph["meta"]["branch"] == "main ← #5 feature/receipts"
    assert any(n.get("change") for n in graph["nodes"])
    assert json.loads((out / "reviews.json").read_text())[0]["key"] == pairs[0]["key"]


def test_server_lists_and_maps_a_merge(merged_repo, tmp_path):
    import http.client

    from keel import site

    out = tmp_path / "maps"
    out.mkdir()
    server = site.start(out, 0, False, merged_repo)
    try:
        def ask(method, path, body=None):
            c = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=120)
            c.request(method, path, body=body, headers={"Content-Type": "application/json"})
            r = c.getresponse()
            return r.status, json.loads(r.read() or b"null")

        status, listed = ask("GET", "/__keel/merges?ref=main")
        assert status == 200 and listed[0]["pr"] == 5
        assert ask("POST", "/__keel/compare", json.dumps({"merge": "not-a-sha"}))[0] == 400
        status, pair = ask("POST", "/__keel/compare", json.dumps({"merge": listed[0]["sha"], "into": "main"}))
        assert status == 200 and pair["merge"]["into"] == "main"
        assert (out / "reviews" / pair["key"] / "index.html").exists()
    finally:
        server.shutdown()


def test_a_folder_inside_a_repository_lists_only_its_own_merges(merged_repo):
    assert [m["pr"] for m in merges.recent(merged_repo / "api")] == [5]
    assert merges.recent(merged_repo / "web") == []
