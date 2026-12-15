"""Runs the TypeScript/JavaScript analyzer (typescript.mjs) under Node and returns its graph."""

from __future__ import annotations

import glob
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from .. import config
from .workspace import inventory

SCRIPT = Path(__file__).with_name("typescript.mjs")
EMPTY = {"nodes": [], "edges": [], "httpCalls": []}
# Analyses that came back empty because Node was missing or failed, not because there is no TypeScript.
# The pipeline does not cache a run that raised this, so fixing Node brings the screens back.
INCOMPLETE = 0
SCRIPT_EXT = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts")
NOT_READ = {"node_modules", ".git", ".venv", "venv", "dist", "build", ".next", "coverage"}
NO_NODE = "Node.js was not found, so TypeScript and JavaScript files were skipped: screens and front-end calls are missing. Install Node 18 or newer, or set KEEL_NODE, then run keel again."
FAILED = "The TypeScript and JavaScript step failed, so those files were skipped: screens and front-end calls are missing. The terminal shows the error; fix it and run keel again."


def _incomplete(reason: str) -> dict:
    """An empty result that says why it is empty. The viewer shows the reason, and the pipeline does not cache it."""
    global INCOMPLETE
    INCOMPLETE += 1
    return {**EMPTY, "skipped": reason}


def has_scripts(repo: Path, files=None) -> bool:
    """Whether `repo` holds any TypeScript or JavaScript for keel to read (git's file list when there is one)."""
    if files is not None:
        return any(f.endswith(SCRIPT_EXT) for f in files)
    seen = set()  # workspaces made of symlinked folders are followed, once each, even when the links loop
    for top, dirs, names in os.walk(repo, followlinks=True):
        real = os.path.realpath(top)
        if real in seen:
            dirs[:] = []
            continue
        seen.add(real)
        dirs[:] = [d for d in dirs if d not in NOT_READ and not d.startswith(".")]
        if any(n.endswith(SCRIPT_EXT) for n in names):
            return True
    return False


def node_binary() -> str | None:
    """KEEL_NODE, else node on PATH, else the newest nvm install (non-interactive shells often miss nvm)."""
    if os.environ.get("KEEL_NODE"):
        # A KEEL_NODE that does not exist means "no Node" (and a notice), not a crash.
        return shutil.which(os.environ["KEEL_NODE"])
    if SCRIPT.with_suffix(".cjs").exists():
        from importlib.metadata import distribution

        runtime = distribution("nodejs-wheel-binaries")
        binary = runtime.locate_file("nodejs_wheel/" + ("node.exe" if os.name == "nt" else "bin/node"))
        if binary.is_file():
            return str(binary)
    found = shutil.which("node")
    if found:
        return found
    nvm = sorted(glob.glob(os.path.expanduser("~/.nvm/versions/node/*/bin/node")))
    return nvm[-1] if nvm else None


class _Server:
    """One Node process kept running (keel watch): it keeps every parsed file, so a run after an edit re-reads only that file."""

    def __init__(self, node: str):
        self.proc = subprocess.Popen([node, str(SCRIPT), "--serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)

    def ask(self, request: dict) -> dict | None:
        try:
            self.proc.stdin.write(json.dumps(request) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
        except (BrokenPipeError, OSError):
            return None
        if not line:
            return None
        out = json.loads(line)
        if "error" in out:
            print(f"keel: TypeScript analysis failed:\n{out['error']}", file=sys.stderr)
            return _incomplete(FAILED)
        return out

    def close(self) -> None:
        if self.proc.poll() is None:
            self.proc.stdin.close()
            self.proc.wait(timeout=5)


_server: _Server | None = None


def keep_running(on: bool) -> None:
    """Keep one Node process (and its parsed files) between analyses, for keel watch."""
    global _server
    if on and _server is None and node_binary():
        _server = _Server(node_binary())
    elif not on and _server is not None:
        _server.close()
        _server = None


def analyze(repo: Path) -> dict:
    """Map the TS/JS code under `repo`: {"nodes", "edges", "httpCalls"}. Empty (with a warning) when Node is missing."""
    files = inventory(repo)
    if not has_scripts(repo, files):
        return dict(EMPTY)  # nothing to read, so Node is not needed
    node = node_binary()
    if not node:
        print("keel: Node.js not found, skipping TypeScript/JavaScript (set KEEL_NODE)", file=sys.stderr)
        return _incomplete(NO_NODE)
    if _server is not None:
        out = _server.ask({"repo": str(repo), "files": files, "config": config.load(repo)})
        if out is not None:
            return out
        keep_running(False)  # the process died: fall back to a one-off run
    out = subprocess.run([node, str(SCRIPT), str(repo)], input=json.dumps({"files": files, "config": config.load(repo)}), capture_output=True, text=True)
    if out.returncode != 0:
        print(f"keel: TypeScript analysis failed:\n{out.stderr.strip()}", file=sys.stderr)
        return _incomplete(FAILED)
    return json.loads(out.stdout)
