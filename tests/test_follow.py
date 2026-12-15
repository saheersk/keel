"""A served map follows git: it rebuilds when its branch or base moves, and new pull requests show up."""

from __future__ import annotations

import http.client
import json

from keel import merges, site

from .conftest import git


def tiny(name="x"):
    return {"meta": {"name": name}, "nodes": [], "edges": [], "findings": []}


def test_a_commit_rebuilds_the_map_and_other_branches_only_refresh_the_list(sample_repo, tmp_path):
    built = []
    out = tmp_path / "out"
    follow = site.Follow(sample_repo, out, rebuild=lambda: built.append(1) or tiny(), fetch=False, build="first")
    follow.check()
    assert built == [] and follow.state["refs"] == 0
    git(sample_repo, "branch", "feature/other")
    follow.check()
    assert built == [] and follow.state["refs"] == 1  # the PR list refreshes; the map stays
    git(sample_repo, "commit", "-q", "--allow-empty", "-m", "third")
    follow.check()
    assert built == [1]
    assert follow.state["build"] not in (None, "first") and not follow.state["building"]
    assert follow.state["build"] in (out / "graph.js").read_text()  # the page compares this stamp


def test_the_base_moving_rebuilds_the_comparison(sample_repo, tmp_path):
    git(sample_repo, "branch", "base", "HEAD~1")
    built = []
    follow = site.Follow(sample_repo, tmp_path / "out", rebuild=lambda: built.append(1) or tiny(), watch=("base",), fetch=False)
    git(sample_repo, "branch", "-f", "base", "HEAD")
    follow.check()
    assert built == [1]


def test_a_broken_commit_keeps_the_server_running(sample_repo, tmp_path):
    def broken():
        raise RuntimeError("could not parse")
    follow = site.Follow(sample_repo, tmp_path / "out", rebuild=broken, fetch=False, build="first")
    git(sample_repo, "commit", "-q", "--allow-empty", "-m", "third")
    follow.check()
    assert follow.state == {**follow.state, "build": "first", "building": False, "error": "could not parse"}


def test_pull_requests_merged_on_the_server_show_up_without_a_pull(sample_repo, tmp_path):
    clone = tmp_path / "clone"
    git(tmp_path, "clone", "-q", str(sample_repo), str(clone))
    follow = site.Follow(clone, tmp_path / "out", fetch=True, fetch_every=0)
    # Someone merges a pull request on the server.
    git(sample_repo, "checkout", "-q", "-b", "feature/receipts", "HEAD~1")
    git(sample_repo, "commit", "-q", "--allow-empty", "-m", "Send receipts")
    git(sample_repo, "checkout", "-q", "main")
    git(sample_repo, "merge", "-q", "--no-ff", "feature/receipts", "-m", "Merge pull request #5 from acme/feature/receipts")
    follow.check()  # fetches
    assert follow.state["refs"] == 1
    assert site.freshest(clone, "HEAD") == "origin/main"
    assert site.freshest(clone, "main") == "origin/main"
    assert [m["pr"] for m in merges.recent(clone, site.freshest(clone, "HEAD"))] == [5]
    # A local branch with commits of its own is not swapped for the remote one.
    git(clone, "commit", "-q", "--allow-empty", "-m", "local work")
    assert site.freshest(clone, "HEAD") == "HEAD"


def test_the_page_asks_the_server_whether_the_map_changed(sample_repo, tmp_path):
    out = tmp_path / "out"
    site.write(tiny(), out)
    follow = site.Follow(sample_repo, out, fetch=False, build="abc")
    for server_follow, want in ((follow, 200), (None, 404)):
        server = site.start(out, 0, open_browser=False, repo=sample_repo, follow=server_follow)
        try:
            conn = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=5)
            conn.request("GET", "/__keel/live")
            response = conn.getresponse()
            body = json.loads(response.read())
            assert response.status == want
            if want == 200:
                assert body == {"build": "abc", "refs": 0, "building": False, "error": ""}
        finally:
            server.shutdown()
            server.server_close()
