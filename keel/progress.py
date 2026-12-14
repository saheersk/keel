"""One status line on the terminal while a big repository is mapped.

Writes to stderr only when it is a terminal (never in CI logs or pipes) and only once a
stage has taken a moment, so small repositories map without any extra output.
Set KEEL_QUIET=1 to turn it off.
"""

from __future__ import annotations

import os
import sys
import time

_start = 0.0
_shown = False
_last = 0.0
_listeners: list = []  # e.g. the local server, which shows each stage in the PR map's picker


def listen(fn) -> None:
    """Call fn(text, done, total) on every stage, terminal or not. Pass None to stop."""
    _listeners.clear()
    if fn:
        _listeners.append(fn)
DELAY = 1.5  # seconds before the first line appears


def _on() -> bool:
    return not os.environ.get("KEEL_QUIET") and hasattr(sys.stderr, "isatty") and sys.stderr.isatty()


def stage(text: str, done: int | None = None, total: int | None = None) -> None:
    """Report what is happening now. Cheap to call often: it redraws at most ten times a second."""
    global _start, _shown, _last
    for fn in _listeners:
        fn(text, done, total)
    now = time.monotonic()
    if not _start:
        _start = now
    if not _on() or now - _start < DELAY or (done is not None and now - _last < 0.1):
        return
    _last = now
    count = f" {done:,}/{total:,}" if done is not None and total else ""
    sys.stderr.write(f"\r\033[2Kkeel ▸ {text}{count}  ({now - _start:.0f}s)")
    sys.stderr.flush()
    _shown = True


def end() -> None:
    """Clear the line, so the report that follows starts clean."""
    global _start, _shown
    if _shown and _on():
        sys.stderr.write("\r\033[2K")
        sys.stderr.flush()
    _start, _shown = 0.0, False
