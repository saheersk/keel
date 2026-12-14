"""Recent merges into a branch, for the PR map: which branch came in, when, and how big it was.

A merge is compared from its first parent (the branch as it was just before) to the merge
commit, so the comparison shows exactly what that merge brought in. Squash merges ("Title (#12)")
and plain merge commits from GitHub, GitLab, Bitbucket and Azure DevOps are recognised.
"""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from . import git

_GITHUB = re.compile(r"^Merge pull request #(\d+) from ([^\s]+)")
_BRANCH = re.compile(r"^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into '?([^'\s]+)'?)?")
_BITBUCKET = re.compile(r"^Merged in (\S+) \(pull request #(\d+)\)")
_AZURE = re.compile(r"^Merged PR (\d+):\s*(.*)")
_SQUASH = re.compile(r"^(.*\S)\s+\(#(\d+)\)\s*$")


def key(base: str, head: str) -> str:
    """The same key the comparison pages are stored under (reviews/<key>/)."""
    return hashlib.sha256(f"{base}/{head}".encode()).hexdigest()[:16]


def branch_name(name: str) -> str:
    """A branch name as given by the viewer, or "" when it does not look like one."""
    name = (name or "")[:200]
    return _strip_remote(name) if re.fullmatch(r"[\w./+@-]+", name) and not name.startswith("-") else ""


def _strip_remote(name: str) -> str:
    return name.split("/", 1)[1] if name.startswith(("origin/", "upstream/")) else name


def describe(subject: str, body: str) -> dict | None:
    """What a merge message says: the branch that came in, its PR number and title. None for an ordinary commit."""
    first_body = next((line.strip() for line in body.splitlines() if line.strip()), "")
    if m := _GITHUB.match(subject):
        source = m.group(2)
        return {"pr": int(m.group(1)), "branch": source.split("/", 1)[1] if "/" in source else source, "title": first_body}
    if m := _BITBUCKET.match(subject):
        return {"pr": int(m.group(2)), "branch": m.group(1), "title": first_body}
    if m := _AZURE.match(subject):
        return {"pr": int(m.group(1)), "branch": "", "title": m.group(2)}
    if m := _BRANCH.match(subject):
        return {"pr": None, "branch": _strip_remote(m.group(1)), "into": _strip_remote(m.group(2) or ""), "title": first_body}
    if m := _SQUASH.match(subject):
        return {"pr": int(m.group(2)), "branch": "", "title": m.group(1), "squash": True}
    return None


def recent(repo: Path, ref: str = "HEAD", limit: int = 15, scan: int = 400) -> list[dict]:
    """The latest merges into `ref`, newest first. Empty when the folder is not a git repository.

    When the mapped folder is part of a larger repository, only merges that changed files inside it count.
    """
    if ref.startswith("-"):
        return []
    inside = bool(git.run(repo, "rev-parse", "--show-prefix"))  # a folder below the repository's top
    only_here = ["--", "."] if inside else []
    log = git.run(repo, "log", "--first-parent", f"-n{scan}", "--format=%H%x1f%P%x1f%an%x1f%aI%x1f%s%x1f%b%x1e", "--end-of-options", ref)
    into = "" if ref == "HEAD" or re.fullmatch(r"[0-9a-f]{7,40}", ref) else _strip_remote(ref)
    if ref == "HEAD":
        name = git.run(repo, "rev-parse", "--abbrev-ref", "HEAD")
        into = "" if name == "HEAD" else name
    out = []
    for record in log.split("\x1e"):
        parts = record.strip("\n").split("\x1f")
        if len(parts) < 6:
            continue
        sha, parents, author, date, subject, body = parts[:6]
        parents = parents.split()
        info = describe(subject, body)
        if not parents or (len(parents) < 2 and not (info and info.get("squash"))):
            continue  # an ordinary commit on the branch itself
        info = info or {"pr": None, "branch": "", "title": subject}
        base = parents[0]
        stat = git.run(repo, "diff", "--shortstat", base, sha, *only_here)
        if inside and not stat:
            continue  # this merge changed nothing in the mapped folder
        files = int(m.group(1)) if (m := re.search(r"(\d+) files? changed", stat)) else 0
        added = int(m.group(1)) if (m := re.search(r"(\d+) insertions?", stat)) else 0
        removed = int(m.group(1)) if (m := re.search(r"(\d+) deletions?", stat)) else 0
        out.append({
            "sha": sha, "base": base, "key": key(base, sha),
            "branch": info.get("branch") or "", "into": info.get("into") or into, "pr": info.get("pr"),
            "title": (info.get("title") or "")[:200], "subject": subject[:200],
            "author": author, "date": date, "files": files, "added": added, "removed": removed,
            "squash": bool(info.get("squash")),
        })
        if len(out) >= limit:
            break
    return out


def find(repo: Path, sha: str) -> dict | None:
    """One merge by its commit, with the same fields as recent()."""
    full = git.run(repo, "rev-parse", "--verify", "--end-of-options", sha + "^{commit}")
    if not full:
        return None
    found = recent(repo, full, limit=1, scan=1)
    return found[0] if found and found[0]["sha"] == full else None
