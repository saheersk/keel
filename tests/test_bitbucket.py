from unittest.mock import Mock

import pytest

from keel import bitbucket

REPO = "team/shop"
PATH = "/2.0/repositories/team/shop/pullrequests/12/comments"
REPORT = bitbucket.MARKER + "\nSummary"


def review(monkeypatch, *pages, repo=REPO, head="new"):
    def ref(name, sha):
        return {"repository": {"full_name": name}, "commit": {"hash": sha}}

    info = {"state": "OPEN", "source": ref(repo, head), "destination": ref(REPO, "dest")}
    request = Mock(side_effect=[info, *pages, {}])
    monkeypatch.setattr(bitbucket, "request", request)
    bitbucket.publish(REPO, "12", "new", "dest", REPORT, "bot")
    return request


def test_create_ignores_other_users_and_replies(monkeypatch):
    other = {"user": {"uuid": "other"}, "content": {"raw": REPORT}}
    reply = dict(other, user={"uuid": "bot"}, parent={"id": 1})
    req = review(monkeypatch, {"values": [other, reply]})
    req.assert_called_with("POST", PATH, REPORT)


@pytest.mark.parametrize("raw", [REPORT, REPORT + " old"])
def test_update_once(monkeypatch, raw):
    bot = {"id": 5, "user": {"uuid": "bot"}, "content": {"raw": raw}}
    req = review(monkeypatch, {"values": [], "next": f"https://api.bitbucket.org{PATH}?page=2"}, {"values": [bot]})
    if raw == REPORT:
        assert req.call_count == 3
    else:
        req.assert_called_with("PUT", PATH + "/5", REPORT)


@pytest.mark.parametrize("opts", [{"repo": "fork/shop"}, {"head": "outdated"}])
def test_no_write_to_fork_or_stale_pr(monkeypatch, opts):
    with pytest.raises(RuntimeError, match="Skipping"):
        review(monkeypatch, **opts)
    assert bitbucket.request.call_count == 1


def test_unexpected_next_url(monkeypatch):
    with pytest.raises(RuntimeError, match="pagination"):
        review(monkeypatch, {"values": [], "next": "https://example.invalid/"})
    assert bitbucket.request.call_count == 2


def test_local_pipeline(sample_repo, monkeypatch, capsys):
    monkeypatch.chdir(sample_repo)
    for key, ref in (("BITBUCKET_PR_DESTINATION_COMMIT", "HEAD~1"), ("BITBUCKET_COMMIT", "HEAD")):
        monkeypatch.setenv(key, bitbucket.git.run(sample_repo, "rev-parse", ref))
    monkeypatch.setattr(bitbucket, "request", Mock(side_effect=AssertionError("unexpected network request")))
    assert bitbucket.main([]) == 0
    output = capsys.readouterr().out
    assert output.startswith(bitbucket.MARKER) and "Affected flows" in output
