"""Enumerate tracked and non-ignored files without executing project code."""

import os
import subprocess
from pathlib import Path

from .. import config


def inventory(root: Path):
    result = subprocess.run(["git", "-C", str(root), "ls-files", "-z", "--cached", "--others", "--exclude-standard"], capture_output=True)
    if result.returncode:
        return None
    excluded = tuple(config.load(root).get("exclude", []))
    return [os.fsdecode(p) for p in result.stdout.split(b"\0") if p and not os.fsdecode(p).startswith(excluded) and not (root / os.fsdecode(p)).is_symlink()]


def walk(root):
    """os.walk over `root`, limited to the files git tracks (or would track) when it is a git repository.

    Folders that hold no such file (node_modules, build output) are not entered at all."""
    seen = set()
    allowed = inventory(root)
    if allowed is not None:
        allowed = set(allowed)
        folders = {"."}
        for f in allowed:
            d = os.path.dirname(f)
            while d and d not in folders:
                folders.add(d)
                d = os.path.dirname(d)
    for directory, dirs, files in os.walk(root, followlinks=True):
        if allowed is None:
            path = Path(directory)
            real = path.resolve()
            if real in seen:
                dirs.clear()
                continue
            seen.add(real)
            yield directory, dirs, [f for f in files if not (path / f).is_symlink()]
            continue
        rel = os.path.relpath(directory, root).replace(os.sep, "/")
        if rel not in folders:  # also stops symlinked folders that lead outside the repository
            dirs.clear()
            continue
        prefix = "" if rel == "." else rel + "/"
        dirs[:] = [d for d in dirs if (prefix + d).rstrip("/") in folders]
        yield directory, dirs, [f for f in files if prefix + f in allowed]
