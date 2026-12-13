"""Cache of raw analyses, so a re-run on unchanged code takes seconds.

A git ref is cached by its commit id (it can never change). The working tree is cached by a fingerprint of
every source and config file it reads (path, size, modified time) plus keel's own analyzer code. The cache
lives outside the repository, in $KEEL_CACHE or ~/.cache/keel, and holds only what keel derived from the code.
Turn it off with KEEL_NO_CACHE=1 or `--no-cache`."""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import time
from pathlib import Path

from . import __version__, git

SOURCE = (".go", ".java", ".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".json", ".jsonc", ".toml", ".cfg", ".ini", ".yaml", ".yml")
NOT_READ = {"node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".expo", "coverage", "site-packages", ".tox"}
KEEP = 40  # entries kept; older ones are removed
_HERE = Path(__file__).parent


def folder() -> Path:
    return Path(os.environ.get("KEEL_CACHE") or Path.home() / ".cache" / "keel")


def enabled() -> bool:
    return os.environ.get("KEEL_NO_CACHE") not in ("1", "true", "yes")


def _code_stamp() -> str:
    """keel's own analyzers: a new keel version or a local edit to keel makes a fresh analysis."""
    h = hashlib.sha1(__version__.encode())
    for f in sorted([*_HERE.glob("*.py"), *(_HERE / "analyzers").glob("*")]):
        if f.is_file():
            st = f.stat()
            h.update(f"{f.name}:{st.st_size}:{st.st_mtime_ns}".encode())
    return h.hexdigest()


def tree_key(repo: Path) -> str:
    h = hashlib.sha1(f"tree:{repo.resolve()}:{_code_stamp()}".encode())
    for top, dirs, files in os.walk(repo):
        dirs[:] = sorted(d for d in dirs if d not in NOT_READ and not d.startswith(".") and not d.startswith("keel-"))
        for name in sorted(files):
            if name.endswith(SOURCE) or name == ".env.example":
                p = os.path.join(top, name)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                h.update(f"{os.path.relpath(p, repo)}:{st.st_size}:{st.st_mtime_ns}\n".encode())
    return h.hexdigest()


def ref_key(repo: Path, ref: str) -> str | None:
    sha = git.run(repo, "rev-parse", "--verify", "--quiet", ref + "^{commit}")
    if not sha:
        return None
    top = git.run(repo, "rev-parse", "--show-toplevel")
    sub = os.path.relpath(repo.resolve(), top) if top else "."
    return hashlib.sha1(f"ref:{sha}:{sub}:{_code_stamp()}".encode()).hexdigest()


def get(key: str | None):
    if not key or not enabled():
        return None
    p = folder() / (key + ".json.gz")
    try:
        with gzip.open(p, "rt") as f:
            data = json.load(f)
        os.utime(p)
        return data
    except (OSError, ValueError, EOFError):
        return None


def put(key: str | None, data) -> None:
    if not key or not enabled():
        return
    d = folder()
    try:
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / f"{key}.{os.getpid()}.tmp"
        with gzip.open(tmp, "wt", compresslevel=3) as f:
            json.dump(data, f, separators=(",", ":"))
        tmp.replace(d / (key + ".json.gz"))
        old = sorted(d.glob("*.json.gz"), key=lambda p: p.stat().st_mtime, reverse=True)[KEEP:]
        for p in old:
            p.unlink(missing_ok=True)
    except OSError:
        pass  # a read-only home or a full disk just means no cache


def clear() -> int:
    n = 0
    for p in folder().glob("*.json.gz"):
        p.unlink(missing_ok=True)
        n += 1
    return n


class Timer:
    def __init__(self):
        self.t = time.perf_counter()

    def __str__(self):
        return f"{time.perf_counter() - self.t:.1f}s"
