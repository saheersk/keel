"""Choose a comparison branch for interactive status without prompting hooks or CI."""

from __future__ import annotations

from pathlib import Path

from . import git


def choose(repo: Path, interactive: bool, requested: str | None = None) -> str | None:
    saved = git.run(repo, "config", "--local", "--get", "keel.base")
    current = git.run(repo, "branch", "--show-current")
    if not current and not requested:
        return None
    branch = requested or saved
    if not branch and interactive:
        refs = git.run(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes").splitlines()
        options = [r for r in refs if r != current and not r.endswith("/HEAD") and r != "origin"]
        if not options:
            return None
        remote = git.run(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
        default = next((r for r in (remote, "origin/main", "main", "master", "production") if r in options), "")
        print(f"Current branch: {current}\nAvailable: {', '.join(options[:12])}")
        try:
            branch = input(f"Production or comparison branch [{default or 'local changes'}] (enter - for local changes): ").strip() or default
        except EOFError:
            return None
        if branch in ("", "-"):
            return None
    if not branch or (branch == current and not requested):
        return None
    if branch.startswith("-") or not git.run(repo, "rev-parse", "--verify", "--quiet", "--end-of-options", branch + "^{commit}"):
        raise RuntimeError(f"Unknown comparison branch {branch!r}. Use keel status --base REF or --set-base BRANCH.")
    if requested:
        if not any(git.run(repo, "show-ref", "--verify", "--hash", prefix + branch) for prefix in ("refs/heads/", "refs/remotes/")):
            raise RuntimeError("Choose an existing local or remote-tracking branch.")
        git.run(repo, "config", "--local", "keel.base", branch)
        if git.run(repo, "config", "--local", "--get", "keel.base") != branch:
            raise RuntimeError("Could not save keel.base in local Git configuration.")
    return branch


def summary(repo: Path, base: str) -> str:
    current = git.run(repo, "branch", "--show-current") or "HEAD"
    counts = git.run(repo, "rev-list", "--left-right", "--count", f"{base}...HEAD").split()
    delta = f"{counts[1]} ahead · {counts[0]} behind" if len(counts) == 2 else ""
    stats = git.run(repo, "diff", "--shortstat", base, "--", ".") or "No tracked file changes"
    untracked = git.run(repo, "ls-files", "--others", "--exclude-standard", "--", ".").splitlines()
    extra = f" · {len(untracked)} untracked" if untracked else ""
    return f"  {base} → {current} + working tree  {delta}\n  {stats}{extra}"
