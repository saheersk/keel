import pytest

from keel import cli


def test_version(capsys):
    with pytest.raises(SystemExit):
        cli.main(["--version"])
    assert capsys.readouterr().out.startswith("keel ")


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
