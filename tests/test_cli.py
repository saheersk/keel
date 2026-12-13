import pytest

from keel import __version__, cli


def test_version(capsys):
    with pytest.raises(SystemExit):
        cli.main(["--version"])
    assert capsys.readouterr().out.strip() == f"keel {__version__}"


def test_status_last_commit(sample_repo, capsys):
    cli.main(["status", str(sample_repo), "--no-color"])
    out = capsys.readouterr().out
    assert "create_order" in out or "SERVER LOGIC" in out


def test_status_uncommitted_work(sample_repo, capsys):
    f = sample_repo / "api" / "deps.py"
    f.write_text(f.read_text() + "\n\ndef extra():\n    return 2\n")
    cli.main(["status", str(sample_repo), "--no-color"])
    assert "HEAD" in capsys.readouterr().out


def test_analyze_writes_site_and_report(sample_repo, tmp_path, capsys):
    out, md = tmp_path / "site", tmp_path / "REPORT.md"
    cli.main(["analyze", str(sample_repo), "--out", str(out), "--report", str(md), "--quiet", "--portable"])
    assert (out / "index.html").exists() and md.read_text().startswith("#")


def test_not_a_repo_is_a_clear_error(tmp_path, capsys):
    with pytest.raises(SystemExit) as e:
        cli.main(["analyze", str(tmp_path), "--base", "HEAD~1", "--quiet", "--out", str(tmp_path / "o")])
    assert e.value.code != 0


def test_branch_prompt_and_local_default(sample_repo, monkeypatch, capsys):
    from keel import baseline
    from tests.conftest import git
    git(sample_repo, "branch", "production", "HEAD~1")
    monkeypatch.setattr("builtins.input", lambda _: "production")
    assert baseline.choose(sample_repo, True) == "production"
    assert baseline.choose(sample_repo, False) is None
    cli.main(["status", str(sample_repo), "--set-base", "production"])
    assert "1 ahead" in capsys.readouterr().out
    assert baseline.choose(sample_repo, False) == "production"
    cli.main(["status", str(sample_repo), "--no-color"])
    assert "production → main" in capsys.readouterr().out
    cli.main(["status", str(sample_repo), "--commit", "HEAD"])
    assert "production →" not in capsys.readouterr().out


def test_bad_branch(sample_repo):
    with pytest.raises(SystemExit, match="Unknown comparison branch"):
        cli.main(["status", str(sample_repo), "--set-base", "not-a-branch"])
