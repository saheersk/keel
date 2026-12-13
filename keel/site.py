"""The output folder: the 3D viewer plus the graph it shows, and a tiny local server for it."""

from __future__ import annotations

import functools
import http.server
import json
import shutil
import threading
import webbrowser
from pathlib import Path

VIEWER = Path(__file__).resolve().parent.parent / "viewer"
VIEWER_FILES = ("index.html", "app.js", "system.js", "failures.js", "vendor.js")


def write(g: dict, out: Path) -> None:
    """Copy the viewer into `out` and write graph.json (for tools) and graph.js (so index.html opens from disk)."""
    if not (VIEWER / "vendor.js").exists():
        raise SystemExit("keel: viewer/vendor.js is missing; run `npm install` in the keel folder to build it")
    out.mkdir(parents=True, exist_ok=True)
    for f in VIEWER_FILES:
        shutil.copy(VIEWER / f, out / f)
    (out / "graph.js").write_text("window.KEEL = " + json.dumps(g, separators=(",", ":")) + ";\n")
    (out / "graph.json").write_text(json.dumps(g, indent=1))


def serve(out: Path, port: int, open_browser: bool = True) -> None:
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(out))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    url = f"http://127.0.0.1:{port}/"
    print(f"serving {url}  (ctrl-c to stop)")
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
