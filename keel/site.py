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
if Path(__file__).with_name("viewer").is_dir():
    VIEWER = Path(__file__).with_name("viewer")
VIEWER_FILES = ("index.html", "app.js", "system.js", "failures.js", "atlas.js", "work.js", "workspace.js", "workspace.css", "vendor.js")


def write(g: dict, out: Path) -> None:
    """Copy the viewer into `out` and write graph.json (for tools) and graph.js (so index.html opens from disk)."""
    if not (VIEWER / "vendor.js").exists():
        raise SystemExit("keel: viewer/vendor.js is missing; run `npm install` in the keel folder to build it")
    out.mkdir(parents=True, exist_ok=True)
    for f in VIEWER_FILES:
        shutil.copy(VIEWER / f, out / f)
    big = len(g.get("nodes", [])) > BIG
    (out / "graph.js").write_text(_graph_js(g, out) if big else "window.KEEL = " + json.dumps(g, separators=(",", ":")) + ";\n")
    # graph.json keeps the full, plain shape for tools; indented only while it is small enough to read
    (out / "graph.json").write_text(json.dumps(g, separators=(",", ":")) if big else json.dumps(g, indent=1))


BIG = 3000        # units; above this the page loads a lighter graph.js
CHUNK = 400       # units of source code per file in code/


def _graph_js(g: dict, out: Path) -> str:
    """A lighter graph.js for big maps.

    Source code goes to code/c<N>.js, loaded only when someone opens a unit's code.
    Edges are written as [source index, target index, kind index, line] and turned back
    into {source, target, kind, line} in the browser before the viewer runs.
    """
    code_dir = out / "code"
    if code_dir.exists():
        shutil.rmtree(code_dir)
    code_dir.mkdir()
    nodes, chunk, n_chunk = [], {}, 0

    def flush() -> None:
        nonlocal chunk, n_chunk
        if chunk:
            (code_dir / f"c{n_chunk}.js").write_text("keelCode(" + json.dumps(chunk, separators=(",", ":")) + ");\n")
            n_chunk += 1
            chunk = {}

    for n in sorted(g["nodes"], key=lambda n: (n.get("file") or "", n.get("line") or 0)):
        n = dict(n)
        if n.get("code"):
            chunk[n["id"]] = n.pop("code")
            n["cc"] = n_chunk
            if len(chunk) >= CHUNK:
                flush()
        nodes.append(n)
    flush()
    index = {n["id"]: i for i, n in enumerate(nodes)}
    extra: list = []  # edge ends that are not units
    def ix(i: str) -> int:
        if i not in index:
            index[i] = len(nodes) + len(extra)
            extra.append(i)
        return index[i]
    kinds: list = []
    packed = []
    for e in g.get("edges", []):
        if e["kind"] not in kinds:
            kinds.append(e["kind"])
        row = [ix(e["source"]), ix(e["target"]), kinds.index(e["kind"])]
        if e.get("line"):
            row.append(e["line"])
        packed.append(row)
    rest = {k: v for k, v in g.items() if k not in ("nodes", "edges")}

    def dump(v: object) -> str:
        return json.dumps(v, separators=(",", ":"))

    return (
        "window.KEEL = " + dump({**rest, "nodes": nodes, "edges": []}) + ";\n"
        "(function (K, P) {\n"
        "  var ids = K.nodes.map(function (n) { return n.id; }).concat(P.x);\n"
        "  K.edges = P.e.map(function (r) { var e = { source: ids[r[0]], target: ids[r[1]], kind: P.k[r[2]] }; if (r[3]) e.line = r[3]; return e; });\n"
        "})(window.KEEL, " + dump({"k": kinds, "x": extra, "e": packed}) + ");\n"
    )


class _Fresh(http.server.SimpleHTTPRequestHandler):
    """Always the latest files (keel watch rewrites them), and no request log in the terminal."""

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass


def start(out: Path, port: int, open_browser: bool = True) -> http.server.ThreadingHTTPServer:
    """Serve `out` on 127.0.0.1 in a background thread."""
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(_Fresh, directory=str(out)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    print(f"serving {url}  (ctrl-c to stop)")
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    return server


def serve(out: Path, port: int, open_browser: bool = True) -> None:
    server = start(out, port, open_browser)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        server.shutdown()
