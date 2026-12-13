"""Set keel up inside a repository: Codex and Claude Code skills, a starter keel.json, and an optional git hook."""

from __future__ import annotations

import json
import stat
import sys
from pathlib import Path

from . import config, git

HOME = Path(__file__).resolve().parent.parent
TEMPLATE = HOME / "skill" / "SKILL.md"
if Path(__file__).with_name("SKILL.md").is_file():
    TEMPLATE = Path(__file__).with_name("SKILL.md")
HOOK_MARK = "# keel post-commit"


def _command() -> str:
    return f'PYTHONPATH="{HOME}" "{sys.executable}" -m keel'


def install(repo: Path, hook: bool = False, agent: str = "claude") -> list[str]:
    """Install into `repo`. Never overwrites an existing keel.json. Returns what was done, one line each."""
    done = []
    targets = {"claude": ".claude", "codex": ".agents"}
    template = TEMPLATE.read_text()
    for name in targets if agent == "both" else (agent,):
        dest = repo / targets[name] / "skills" / "keel" / "SKILL.md"
        dest.parent.mkdir(parents=True, exist_ok=True)
        # Codex skills can be shared across a team without embedding local installation paths.
        command = "keel" if name == "codex" else _command()
        dest.write_text(template.replace("{{KEEL}}", command))
        done.append(f"installed {name} skill: {dest}")
    cfg = repo / config.FILENAME
    if not cfg.exists():
        cfg.write_text(json.dumps(config.STARTER, indent=2) + "\n")
        done.append(f"wrote {cfg}")
    ignore = repo / ".gitignore"
    if not ignore.exists() or ".keel/" not in ignore.read_text().splitlines():
        with ignore.open("a") as f:
            f.write("\n# keel output\n.keel/\n")
        done.append(f"added .keel/ to {ignore}")
    if hook:
        done.append(install_hook(repo))
    return done


def install_hook(repo: Path) -> str:
    """Append a post-commit hook that prints the terminal view of the commit. It never blocks a commit."""
    top = git.run(repo, "rev-parse", "--show-toplevel")
    if not top:
        return "skipped git hook: not a git repository"
    hooks = Path(git.run(repo, "rev-parse", "--git-path", "hooks"))
    hooks = hooks if hooks.is_absolute() else Path(top) / hooks
    hooks.mkdir(parents=True, exist_ok=True)
    path = hooks / "post-commit"
    text = path.read_text() if path.exists() else "#!/bin/sh\n"
    if HOOK_MARK in text:
        return f"git hook already installed: {path}"
    text += f'\n{HOOK_MARK}: what this commit touches and any breaking points\n{_command()} status "{repo.resolve()}" --commit HEAD || true\n'
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return f"installed git hook: {path}"
