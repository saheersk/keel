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
