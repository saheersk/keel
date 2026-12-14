import io

from keel import progress


class _Terminal(io.StringIO):
    def isatty(self):
        return True


def test_progress_only_on_a_terminal(monkeypatch):
    monkeypatch.setattr(progress, "DELAY", 0)
    monkeypatch.delenv("KEEL_QUIET", raising=False)
    term = _Terminal()
    monkeypatch.setattr("sys.stderr", term)
    progress.stage("reading Python", 3, 10)
    progress.end()
    assert "reading Python 3/10" in term.getvalue() and term.getvalue().endswith("\r\033[2K")

    pipe = io.StringIO()  # CI logs and pipes stay clean
    monkeypatch.setattr("sys.stderr", pipe)
    progress.stage("reading Python", 3, 10)
    progress.end()
    assert pipe.getvalue() == ""


def test_progress_quiet(monkeypatch):
    monkeypatch.setattr(progress, "DELAY", 0)
    monkeypatch.setenv("KEEL_QUIET", "1")
    term = _Terminal()
    monkeypatch.setattr("sys.stderr", term)
    progress.stage("checking for issues")
    progress.end()
    assert term.getvalue() == ""


def test_listeners_hear_every_stage_even_off_a_terminal():
    from keel import progress

    heard = []
    progress.listen(lambda *a: heard.append(a))
    try:
        progress.stage("reading Python", 3, 10)
    finally:
        progress.listen(None)
    progress.stage("not heard")
    progress.end()
    assert heard == [("reading Python", 3, 10)]
