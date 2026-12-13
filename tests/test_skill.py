import os
import stat

from keel import skill

from .conftest import git


def test_install_skill_and_hook(sample_repo):
    (sample_repo / ".gitignore").write_text("node_modules/\n")
    done = skill.install(sample_repo, hook=True)
    assert (sample_repo / ".claude/skills/keel/SKILL.md").exists()
    assert "{{KEEL}}" not in (sample_repo / ".claude/skills/keel/SKILL.md").read_text()
    assert (sample_repo / "keel.json").exists()
    assert ".keel/" in (sample_repo / ".gitignore").read_text()
    hook = sample_repo / ".git" / "hooks" / "post-commit"
    assert hook.stat().st_mode & stat.S_IXUSR and skill.HOOK_MARK in hook.read_text()
    assert any("hook" in line for line in done)
    assert "already installed" in skill.install_hook(sample_repo)  # idempotent


def test_hook_never_blocks_a_commit(sample_repo):
    skill.install_hook(sample_repo)
    (sample_repo / "README.md").write_text("hello\n")
    git(sample_repo, "add", "-A")
    git(sample_repo, "commit", "-q", "-m", "third")  # would raise if the hook failed the commit
    assert os.path.exists(sample_repo / "README.md")


def test_codex_install_and_shared_hook(sample_repo):
    from keel import cli

    cfg = sample_repo / "keel.json"
    cfg.write_text('{"watch": []}')
    cli.main(["install-skill", str(sample_repo), "--agent", "codex", "--hook"])
    codex = sample_repo / ".agents/skills/keel/SKILL.md"
    claude = sample_repo / ".claude/skills/keel/SKILL.md"
    assert codex.exists() and not claude.exists()
    assert str(skill.HOME) not in codex.read_text()
    assert "{{KEEL}}" not in codex.read_text()
    cli.main(["install-skill", str(sample_repo), "--agent", "both", "--hook"])
    assert claude.exists() and codex.exists()
    assert cfg.read_text() == '{"watch": []}'
    assert (sample_repo / ".gitignore").read_text().splitlines().count(".keel/") == 1
    assert (sample_repo / ".git/hooks/post-commit").read_text().count(skill.HOOK_MARK) == 1
