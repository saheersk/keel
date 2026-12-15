"""Skyline's PR walk: each commit of a change with the changed units it touched, oldest first."""

from __future__ import annotations

from keel import git as keel_git
from keel import pipeline

from .conftest import git, needs_node


def test_commits_lists_the_change_oldest_first(sample_repo):
    orders = sample_repo / "api/routers/orders.py"
    orders.write_text(orders.read_text() + "\n# third\n")
    git(sample_repo, "commit", "-q", "-am", "third | with a bar")
    out = keel_git.commits(sample_repo, "HEAD~2", "HEAD")
    assert [c["title"] for c in out] == ["second", "third | with a bar"]
    assert out[0]["author"] == "Test Author" and "@" not in str(out)
    assert "api/routers/orders.py" in out[1]["files"]
    assert keel_git.commits(sample_repo, "--all") == []


def test_working_tree_edits_come_last(sample_repo):
    (sample_repo / "notes.txt").write_text("new")
    out = keel_git.commits(sample_repo, "HEAD~1")
    assert out[-1]["title"] == "Not committed yet" and "notes.txt" in out[-1]["files"]


@needs_node
def test_the_map_names_what_each_commit_changed(built):
    steps = built["diff"]["commits"]
    assert [s["title"] for s in steps] == ["second"]
    by_id = {n["id"]: n for n in built["nodes"]}
    files = {by_id[i]["file"] for i in steps[0]["changed"]}
    assert "api/routers/orders.py" in files
    assert set(steps[0]["changed"]) <= set(built["diff"]["changed"])


def test_no_commit_steps_for_several_repositories(tmp_path):
    assert pipeline._commit_steps([tmp_path, tmp_path], "main", None, {}, ["x"]) == []
