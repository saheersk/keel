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


def node_binary() -> str | None:
    """KEEL_NODE, else node on PATH, else the newest nvm install (non-interactive shells often miss nvm)."""
    if os.environ.get("KEEL_NODE"):
        return os.environ["KEEL_NODE"]
    found = shutil.which("node")
    if found:
        return found
    nvm = sorted(glob.glob(os.path.expanduser("~/.nvm/versions/node/*/bin/node")))
    return nvm[-1] if nvm else None


def analyze(repo: Path) -> dict:
    """Map the TS/JS code under `repo`: {"nodes", "edges", "httpCalls"}. Empty (with a warning) when Node is missing."""
    node = node_binary()
    if not node:
        print("keel: Node.js not found, skipping TypeScript/JavaScript (set KEEL_NODE)", file=sys.stderr)
        return dict(EMPTY)
    out = subprocess.run([node, str(SCRIPT), str(repo)], input=json.dumps({"files": inventory(repo), "config": config.load(repo)}), capture_output=True, text=True)
    if out.returncode != 0:
        print(f"keel: TypeScript analysis failed:\n{out.stderr.strip()}", file=sys.stderr)
        return dict(EMPTY)
    return json.loads(out.stdout)
