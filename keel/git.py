"""Git helpers: run git, snapshot a ref into a folder, and who changed which file."""

from __future__ import annotations

import collections
import os
import shutil
import subprocess
from pathlib import Path


def run(repo: Path, *args: str) -> str:
    """git output, or "" when git fails or the folder is not a repository."""
    try:
        return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def is_repo(repo: Path) -> bool:
    return run(repo, "rev-parse", "--is-inside-work-tree") == "true"


def extract_ref(repo: Path, ref: str, dest: Path) -> None:
    """Write the tree of `ref` (only the part under `repo`, if repo is a subfolder) into `dest`."""
    top = run(repo, "rev-parse", "--show-toplevel")
    if not top:
        raise RuntimeError(f"{repo} is not inside a git repository")
    prefix = os.path.relpath(repo.resolve(), top)
    archive = subprocess.run(["git", "-C", top, "archive", "--format=tar", ref] + ([prefix] if prefix != "." else []),
                             capture_output=True, check=True).stdout
    subprocess.run(["tar", "-x", "-C", str(dest)], input=archive, check=True)
    if prefix != ".":
        for p in (dest / prefix).iterdir():
            shutil.move(str(p), dest / p.name)


def ownership(repo: Path) -> dict:
    """file -> {"authors": Counter(name -> commits), "commits", "last"} from the (non-merge) history. Names only, never emails."""
    log = run(repo, "log", "--no-merges", "--format=@@%an|%as", "--name-only")
    files: dict = {}
    author = date = None
    for line in log.splitlines():
        if line.startswith("@@"):
            author, date = line[2:].split("|", 1)
        elif line.strip() and author:
            f = files.setdefault(line.strip(), {"authors": collections.Counter(), "commits": 0, "last": None, "authorLast": {}})
            f["authors"][author] += 1
            f["authorLast"][author] = max(f["authorLast"].get(author) or date, date)
            f["commits"] += 1
            f["last"] = max(f["last"] or date, date)
    return files


def commits(repo: Path, base: str, head: str | None = None, limit: int = 80) -> list[dict]:
    """The commits a change adds on top of `base`, oldest first: [{"sha", "title", "author", "date", "files"}].
    With no `head` the working tree is the change, so edits not committed yet come last. Names only, never emails;
    paths are relative to `repo`."""
    if not base or base.startswith("-") or (head or "").startswith("-"):
        return []
    log = run(repo, "log", "--no-merges", "--relative", f"--max-count={limit}", "--format=@@%h|%an|%as|%s", "--name-only",
              f"{base}..{head or 'HEAD'}", "--")
    out: list[dict] = []
    for line in log.splitlines():
        if line.startswith("@@"):
            sha, author, date, title = (line[2:].split("|", 3) + ["", "", ""])[:4]
            out.append({"sha": sha, "title": title.strip() or sha, "author": author, "date": date, "files": []})
        elif line.strip() and out:
            out[-1]["files"].append(line.strip())
    out.reverse()
    if head is None:
        pending = run(repo, "diff", "--relative", "--name-only", "HEAD").splitlines()
        pending += run(repo, "ls-files", "--others", "--exclude-standard").splitlines()
        if pending:
            out.append({"sha": "", "title": "Not committed yet", "author": "", "date": "", "files": [f.strip() for f in pending if f.strip()]})
    return out


def annotate_owners(nodes: dict, owners: dict) -> None:
    for n in nodes.values():
        o = owners.get(n.get("file") or "")
        if o:
            top = sorted(o["authors"].items(), key=lambda x: -x[1])[:5]  # a Counter, or a plain dict from the cache
            n["owners"] = [{"name": a, "commits": c, "last": o.get("authorLast", {}).get(a)} for a, c in top]
            n["churn"] = o["commits"]
            n["lastChange"] = o["last"]


def blame_lines(repo: Path, file: str, lines: list[int]) -> dict:
    """line -> author name of the commit that last changed it. One `git blame` per file; lines not yet committed are
    left out, so the caller falls back to the file's history. Names only, never emails."""
    if not lines:
        return {}
    ranges = [a for n in sorted(set(lines)) for a in ("-L", f"{n},{n}")]
    out, cur, finals = {}, None, {}
    for line in run(repo, "blame", "--line-porcelain", *ranges, "--", file).splitlines():
        parts = line.split(" ")
        if len(parts) >= 3 and len(parts[0]) == 40 and parts[1].isdigit() and parts[2].isdigit():
            cur = (parts[0], int(parts[2]))
        elif line.startswith("author ") and cur:
            finals[cur[1]] = None if cur[0] == "0" * 40 else line[7:]
    for n, author in finals.items():
        if author and author != "Not Committed Yet":
            out[n] = author
    return out
