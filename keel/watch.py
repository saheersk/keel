"""keel watch: keep the map open and up to date while you code.

The first run is a normal analysis. After that keel keeps every parsed file in memory (one Node process
stays running for TypeScript and JavaScript) and checks the code every second: when a file is saved it
re-reads only the changed files, rebuilds the map, and the open viewer reloads itself."""

from __future__ import annotations

import json
import time
from pathlib import Path

from . import cache, pipeline, runtime, site
from .analyzers import typescript


def _write(g: dict, out: Path, version: int, took: float) -> None:
    g["meta"]["live"] = True  # the viewer asks for live.json only on maps keel watch serves
    site.write(g, out)
    # written last: the viewer reloads when this changes, so graph.js is complete by then
    (out / "live.json").write_text(json.dumps({"v": version, "took": round(took, 2), "generated": g["meta"]["generated"]}))


def run(
    repo: Path,
    out: Path,
    port: int,
    base: str | None = None,
    repos=(),
    open_browser: bool = True,
    interval: float = 1.0,
    rounds: int | None = None,
    telemetry: Path | None = None,
    otlp_port=None,
    include_architecture: bool = False,
) -> None:
    """Map `repo`, serve the viewer, and rebuild on every save. `rounds` stops after that many rebuilds (for tests)."""
    repo = repo.resolve()
    from .collector import Collector

    receiver = Collector(otlp_port) if otlp_port is not None else None
    if receiver:
        print(f"OTLP JSON: http://127.0.0.1:{receiver.server.server_port}/v1/traces")

    def stamp():
        return cache.tree_key(repo), telemetry.stat().st_mtime_ns if telemetry and telemetry.exists() else None

    def build():
        graph = pipeline.build(repo, base, repos=repos)
        if include_architecture:
            from . import architecture, config

            roots, _ = pipeline.repository_roots(repo, repos, config.load(repo))
            architecture.attach(graph, roots, None, None, base=base)
        if receiver:
            graph["runtime"] = receiver.snapshot(graph)
        if telemetry:
            graph["runtime"] = runtime.summarize(graph, telemetry)
        return graph

    pipeline.CACHE_TREE = False
    typescript.keep_running(True)
    server = follow = None
    try:
        seen = stamp()  # before the first build, so a save during it is not missed
        t = time.perf_counter()
        g = build()
        version = 1
        _write(g, out, version, time.perf_counter() - t)
        print(f"keel watch: mapped {len(g['nodes'])} units in {time.perf_counter() - t:.1f}s")
        if port:
            # Saves rebuild the map here; the follower only keeps the list of pull requests current.
            follow = site.Follow(repo, out).start()
            server = site.start(out, port, open_browser, repo, follow)
        done = 0
        while rounds is None or done < rounds:
            time.sleep(interval)
            if receiver:
                live = receiver.snapshot(g)
                tmp = out / "activity.tmp"
                tmp.write_text(json.dumps(live))
                tmp.replace(out / "activity.json")
            now = stamp()
            if now == seen:
                continue
            seen = now
            t = time.perf_counter()
            try:
                g = build()
            except Exception as e:  # a half-saved file must not stop the watch
                print(f"keel watch: could not map this version ({e}); waiting for the next save")
                continue
            version += 1
            _write(g, out, version, time.perf_counter() - t)
            done += 1
            n = len(g["findings"])
            print(f"keel watch: updated in {time.perf_counter() - t:.1f}s · {len(g['nodes'])} units · {n} finding{'s' if n != 1 else ''}")
    except KeyboardInterrupt:
        pass
    finally:
        typescript.keep_running(False)
        pipeline.CACHE_TREE = True
        if receiver:
            receiver.close()
        if follow:
            follow.stop()
        if server:
            server.shutdown()
            server.server_close()
