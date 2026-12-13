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
    seen = set()
    allowed = inventory(root)
    allowed = set(allowed) if allowed is not None else None
    for directory, dirs, files in os.walk(root, followlinks=True):
        path = Path(directory)
        real = path.resolve()
        if real in seen or (allowed is not None and not real.is_relative_to(root)):
            dirs.clear()
            continue
        seen.add(real)
        yield (
            directory,
            dirs,
            [f for f in files if not (path / f).is_symlink() and (allowed is None or str((path / f).relative_to(root)) in allowed)],
        )
