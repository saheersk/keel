"""The output folder: the 3D viewer plus the graph it shows, and a tiny local server for it."""

from __future__ import annotations

import functools
import http.server
import ipaddress
import json
import os
import shutil
import subprocess
import threading
import time
import webbrowser
from pathlib import Path

VIEWER = Path(__file__).resolve().parent.parent / "viewer"
if Path(__file__).with_name("viewer").is_dir():
    VIEWER = Path(__file__).with_name("viewer")
VIEWER_FILES = ("index.html", "app.js", "system.js", "city.js", "city.css", "failures.js", "atlas.js", "work.js", "workspace.js", "change.js", "architecture.js", "insights.js", "workspace.css", "vendor.js")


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
    """Always the latest files (keel watch rewrites them), and no request log in the terminal.

    When the server was started from a repository it also answers two local requests, so the
    PR map can compare branches without a terminal:
      GET  /__keel/refs     the branches and tags to choose from
      POST /__keel/compare  {"base": ref, "head": ref}  builds reviews/<key>/ and returns it
      GET  /__keel/compare/status  what that build is doing now, for the picker's progress line
      GET  /__keel/merges?ref=name  the latest merges into a branch
      POST /__keel/compare  {"merge": sha}  builds what that one merge brought in
      GET  /__keel/live     whether the map was rebuilt or the branches moved (see Follow)
    """

    repo: Path | None = None
    out: Path | None = None
    follow: Follow | None = None
    lock = threading.Lock()
    status: dict = {"busy": False}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass

    def _json(self, code: int, body: object) -> None:
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _local(self) -> bool:
        # Only this machine's pages may ask: a page elsewhere cannot make the server run git.
        host = (self.headers.get("Host") or "").split(":")[0]
        origin = self.headers.get("Origin")
        ok = host in ("127.0.0.1", "localhost") and (not origin or origin.split("//")[-1].split(":")[0] in ("127.0.0.1", "localhost"))
        if not ok:
            self._json(403, {"error": "local requests only"})
        return ok

    def do_GET(self):
        if self.path.split("?")[0] == "/__keel/refs":
            if not self._local():
                return
            if not self.repo:
                return self._json(404, {"error": "this map was not served from a repository"})
            return self._json(200, refs(self.repo))
        if self.path.split("?")[0] == "/__keel/merges":
            if not self._local():
                return
            if not self.repo:
                return self._json(404, {"error": "this map was not served from a repository"})
            from urllib.parse import parse_qs, urlsplit

            from . import merges
            ref = (parse_qs(urlsplit(self.path).query).get("ref") or ["HEAD"])[0][:200]
            return self._json(200, merges.recent(self.repo, freshest(self.repo, ref or "HEAD")))
        if self.path.split("?")[0] == "/__keel/live":
            if not self._local():
                return
            if not self.follow:
                return self._json(404, {"error": "this map does not follow git"})
            return self._json(200, dict(self.follow.state))
        if self.path.split("?")[0] == "/__keel/compare/status":
            if not self._local():
                return
            return self._json(200, dict(_Fresh.status))
        return super().do_GET()

    def do_POST(self):
        if self.path.split("?")[0] != "/__keel/compare":
            return self._json(404, {"error": "not found"})
        if not self._local():
            return
        if not self.repo or not self.out:
            return self._json(404, {"error": "this map was not served from a repository"})
        try:
            size = min(int(self.headers.get("Content-Length") or 0), 4096)
            ask = json.loads(self.rfile.read(size) or b"{}")
            merge = str(ask.get("merge") or "")
            base, head = str(ask.get("base") or ""), str(ask.get("head") or "")
            if merge:
                if not all(c in "0123456789abcdef" for c in merge) or not 7 <= len(merge) <= 40:
                    raise ValueError("Pick a merge from the list.")
            elif not base or not head or base.startswith("-") or head.startswith("-"):
                raise ValueError("Choose two revisions.")
        except (ValueError, json.JSONDecodeError) as e:
            return self._json(400, {"error": str(e)})
        from . import branch_maps, progress
        with self.lock:  # one comparison at a time; each one maps the repository twice
            _Fresh.status = {"busy": True, "text": "starting", "started": time.time()}
            progress.listen(lambda text, done, total: _Fresh.status.update(text=text, done=done, total=total))
            try:
                pair = branch_maps.add_merge(self.repo, self.out, merge, str(ask.get("into") or "")) if merge else branch_maps.add_pair(self.repo, self.out, base, head)
            except ValueError as e:
                return self._json(400, {"error": str(e)})
            finally:
                progress.listen(None)
                _Fresh.status = {"busy": False}
        return self._json(200, pair)


def refs(repo: Path) -> dict:
    """Branches (local first, then remote) and the newest tags, for the PR map's pickers."""
    from . import git
    def names(*pattern: str) -> list[str]:
        # origin/HEAD only points at another branch, and its short name is just "origin"
        out = git.run(repo, "for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(refname:short)", *pattern) or ""
        return [short for full, _, short in (line.partition("\t") for line in out.splitlines()) if short and not full.endswith("/HEAD")]
    current = git.run(repo, "rev-parse", "--abbrev-ref", "HEAD") or ""
    return {"current": current if current != "HEAD" else "", "branches": names("refs/heads", "refs/remotes")[:200],
            "tags": names("refs/tags")[:50]}


def freshest(repo: Path, ref: str) -> str:
    """`ref`, or its remote branch when that is ahead of it: a pull request merged on the server shows up before
    anyone pulls. A local branch with commits of its own stays as it is."""
    from . import git
    name = git.run(repo, "rev-parse", "--abbrev-ref", "HEAD") if ref == "HEAD" else ref
    if not name or name == "HEAD" or name.startswith("-") or name.startswith(("origin/", "upstream/")):
        return ref
    remote = git.run(repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", name + "@{upstream}")
    if not remote and git.run(repo, "rev-parse", "--verify", "--quiet", "--end-of-options", "origin/" + name):
        remote = "origin/" + name
    if not remote or remote.startswith("-"):
        return ref
    try:  # only when the local branch is already part of the remote one
        subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", name, remote], capture_output=True, check=True)
    except (OSError, subprocess.CalledProcessError):
        return ref
    return remote


def stamp(g: dict) -> dict:
    """Mark a map that a server keeps up to date. The open page reloads when the server holds a newer stamp."""
    g["meta"]["build"] = f"{time.time_ns():x}"
    return g


class Follow:
    """Keeps a served map in step with git, so nobody has to run keel again and reload the page.

    Every few seconds it reads the commits the map stands on: HEAD (the branch on disk), and the base and head
    it was compared with. When one moves (a commit, a merge, a pull, or a fetch that moves the base) it maps the
    code again in the background and the open page reloads itself, on the same view. Any other branch moving
    only refreshes the list of pull requests. About once a minute it fetches from the remote, without asking for
    a password, so pushes and pull requests merged on the server show up too.
    """

    def __init__(self, repo: Path, out: Path, rebuild=None, watch=(), fetch: bool = True,
                 every: float = 3.0, fetch_every: float = 60.0, build: str | None = None):
        self.repo, self.out, self.rebuild, self.fetch = repo, out, rebuild, fetch
        self.refs = ["HEAD", *[r for r in watch if r and not r.startswith("-")]]
        self.every, self.fetch_every = every, fetch_every
        self.state = {"build": build, "refs": 0, "building": False, "error": ""}
        self._heads, self._all = self._read_heads(), self._read_all()
        self._fetched = time.monotonic()
        self._told = False
        self._stop = threading.Event()

    def _read_heads(self) -> dict:
        from . import git
        return {r: git.run(self.repo, "rev-parse", "--verify", "--quiet", "--end-of-options", r + "^{commit}") for r in self.refs}

    def _read_all(self) -> str:
        from . import git
        return git.run(self.repo, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes", "refs/tags")

    def pull(self) -> None:
        """git fetch from every remote, never prompting: a missing password or key just skips it."""
        from . import git
        if not git.run(self.repo, "remote"):
            return
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}
        env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        try:
            subprocess.run(["git", "-C", str(self.repo), "fetch", "--quiet", "--all"], capture_output=True, check=True,
                           timeout=60, env=env, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            if not self._told:
                self._told = True
                print("keel: could not fetch from the remote; new pushes show up after you pull", flush=True)

    def check(self) -> None:
        """One round: fetch when due, refresh the branch list, rebuild the map when what it maps has moved."""
        if self.fetch and time.monotonic() - self._fetched >= self.fetch_every:
            self._fetched = time.monotonic()
            self.pull()
        everything = self._read_all()
        if everything != self._all:
            self._all = everything
            self.state["refs"] += 1
        heads = self._read_heads()
        if heads == self._heads:
            return
        self._heads = heads
        if self.rebuild:
            self._build()

    def _build(self) -> None:
        with _Fresh.lock:  # never at the same time as a comparison the page asked for
            self.state.update(building=True, error="")
            t = time.perf_counter()
            try:
                g = stamp(self.rebuild())
                write(g, self.out)
                self.state["build"] = g["meta"]["build"]
                print(f"keel: the branch moved; map updated in {time.perf_counter() - t:.1f}s", flush=True)
            except Exception as e:  # a broken commit must not stop the server
                self.state["error"] = str(e)[:300]
                print(f"keel: could not map the new commit ({e})", flush=True)
            finally:
                self.state["building"] = False

    def start(self) -> Follow:
        def loop():
            while not self._stop.wait(self.every):
                try:
                    self.check()
                except Exception as e:  # keep following
                    print(f"keel: could not read git ({e})", flush=True)
        threading.Thread(target=loop, daemon=True).start()
        return self

    def stop(self) -> None:
        self._stop.set()


def bind_host() -> str:
    """The address keel's servers listen on: 127.0.0.1 unless KEEL_HOST says otherwise.

    A container sets KEEL_HOST=0.0.0.0 so a published port can reach it. Publish that port on the
    host's 127.0.0.1 only: the viewer shows your code, and its comparison endpoints run git.
    """
    host = os.environ.get("KEEL_HOST", "").strip() or "127.0.0.1"
    try:
        ipaddress.ip_address(host)
    except ValueError:
        raise SystemExit(f"keel: KEEL_HOST must be an IP address such as 127.0.0.1 or 0.0.0.0, not {host!r}") from None
    return host


def start(out: Path, port: int, open_browser: bool = True, repo: Path | None = None,
          follow: Follow | None = None) -> http.server.ThreadingHTTPServer:
    """Serve `out` on 127.0.0.1 (or KEEL_HOST) in a background thread. `follow` keeps it in step with git."""
    handler = type("_Served", (_Fresh,), {"repo": repo, "out": out, "follow": follow})
    host = bind_host()
    server = http.server.ThreadingHTTPServer((host, port), functools.partial(handler, directory=str(out)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    if host == "127.0.0.1":
        print(f"serving {url}  (ctrl-c to stop)")
    else:
        # Inside a container there is no browser to open; the host opens the published port.
        print(f"serving on {host}:{port}; open {url} on the machine that publishes this port  (ctrl-c to stop)")
        open_browser = False
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    return server


def serve(out: Path, port: int, open_browser: bool = True, repo: Path | None = None, follow: Follow | None = None) -> None:
    server = start(out, port, open_browser, repo, follow)
    if follow:
        follow.start()
        print("keel: following git; the open map updates when the branch or its base moves", flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        if follow:
            follow.stop()
        server.shutdown()
