"""Collect only source facts first, then resolve HTTP and tests across all roots."""

from __future__ import annotations

from pathlib import Path

from .. import graph, linking, progress
from . import polyglot, python, typescript


def analyze_tree(repo: Path, *, defer=False) -> dict:
    progress.stage("reading Python")
    py = python.analyze(repo)
    progress.stage("reading JavaScript and TypeScript")
    ts = typescript.analyze(repo)
    result = {
        "nodes": {n["id"]: n for n in py["nodes"] + ts["nodes"]},
        "edges": py["edges"] + ts["edges"],
        "http": py.get("httpCalls", []) + ts["httpCalls"],
        "tests": py.get("tests", []) + ts.get("tests", []),
        "parseErrors": py.get("parseErrors", []) + ts.get("parseErrors", []),
        "servers": ts.get("servers", []),
        "proxies": ts.get("proxies", []),
        "ports": ts.get("ports", {}),
        "skippedFiles": ts.get("skippedFiles", []),
        "notices": [ts["skipped"]] if ts.get("skipped") else [],
    }
    progress.stage("reading other languages")
    extra = polyglot.analyze(repo)
    result["nodes"].update(extra["nodes"])
    result["edges"].extend(extra["edges"])
    result["http"].extend(extra["calls"])
    result["parseErrors"].extend(extra["errors"])
    progress.stage("reading packages")
    from .. import packages

    result["packages"] = packages.scan(repo)
    return result if defer else finish(result)


def finish(result):
    progress.stage("linking calls across the code")
    nodes, edges = result["nodes"], result["edges"]
    for nid, node in list(nodes.items()):
        if node["kind"] == "external":
            host = node["name"].strip().lower().split("://")[-1].split("/")[0].split(":")[0]
            if host in {"", "localhost", "127.0.0.1", "0.0.0.0"}:
                del nodes[nid]
    calls = result.pop("http")
    # The generic TS pass also sees some framework-specific calls.
    specific = {(c["source"], c["line"], c["method"]) for c in calls if "server" in c}
    calls = [c for c in calls if "server" in c or (c["source"], c["line"], c["method"]) not in specific or not c["path"].startswith("{}")]
    # Propagate the server boundary over local calls only. HTTP starts a new process.
    downstream, _ = graph.adjacency([e for e in edges if e["kind"] in ("handles", "depends", "calls", "runs")])
    for endpoint in list(nodes.values()):
        if endpoint["kind"] not in ("endpoint", "job"):
            continue
        process = endpoint.get("server") or endpoint.get("repo") or "API"
        for nid in graph.reach([endpoint["id"]], downstream):
            n = nodes.get(nid)
            if not n:
                continue
            if n.get("lang") == "ts" and n["kind"] == "function":
                n["kind"] = "service"
            if endpoint["kind"] == "endpoint" and process not in n.setdefault("servers", []):
                n["servers"].append(process)
    for c in calls:
        if nodes[c["source"]].get("servers"):
            c["server"] = True
    result["unresolvedCalls"] = linking.link_http(nodes, edges, calls)
    linking.link_tests(nodes, edges, result.pop("tests"))
    for edge in edges:
        if edge.get("connection") and edge["target"] in nodes:
            conns = nodes[edge["target"]].setdefault("connections", [])
            if edge["connection"] not in conns:
                conns.append(edge["connection"])
    graph.assign_layers(nodes)
    result["edges"] = graph.clean_edges(nodes, edges)
    return result


def combine(parts, services):
    result = {"nodes": {}, "edges": [], "tests": [], "http": [], "parseErrors": [], "skippedFiles": [], "servers": [], "proxies": [], "ports": {}, "notices": []}
    for label, data in parts.items():

        def scoped(nid, label=label):
            return nid.replace(":", ":" + label + "/", 1)

        for n in [*data["nodes"].values(), *data["tests"]]:
            n["repo"] = label
            n["id"] = scoped(n["id"])
            if n.get("file"):
                n["file"] = label + "/" + n["file"]
            if n.get("server"):
                n["server"] = label + "/" + n["server"]
            if n["kind"] == "test":
                n["calls"] = [scoped(x) for x in n["calls"]]
                result["tests"].append(n)
            else:
                result["nodes"][n["id"]] = n
        for e in data["edges"]:
            result["edges"].append({**e, "source": scoped(e["source"]), "target": scoped(e["target"])})
        for c in data["http"]:
            result["http"].append({**c, "source": scoped(c["source"]), "destination": services.get(c.get("service"))})
        result["servers"].extend(label + "/" + x for x in data["servers"])
        result["proxies"].extend({**x, "server": label + "/" + x["server"]} for x in data.get("proxies", []))
        result["ports"].update({label + "/" + k: v for k, v in data.get("ports", {}).items()})
        for k in ("parseErrors", "skippedFiles"):
            result[k].extend({**x, "file": label + "/" + x["file"]} for x in data[k])
        result["notices"].extend(n for n in data.get("notices", []) if n not in result["notices"])
        _merge_packages(result, data.get("packages"), label)
    return finish(result)


def _merge_packages(result, data, label):
    """Each repository's packages, with folders under its name; a library used in several repositories is one library."""
    if not data:
        return
    from .. import packages

    part = packages.scoped(data, label)
    into = result.setdefault("packages", {"local": [], "libraries": [], "librariesTotal": 0, "declaredUnused": 0})
    into["local"].extend(part["local"])
    libs = {(x["ecosystem"], x["name"]): x for x in into["libraries"]}
    for lib in part["libraries"]:
        have = libs.get((lib["ecosystem"], lib["name"]))
        if have is None:
            libs[(lib["ecosystem"], lib["name"])] = {**lib, "usedBy": dict(lib["usedBy"])}
            continue
        have["files"] += lib["files"]
        have["versions"] = sorted(set(have["versions"]) | set(lib["versions"]))[:4]
        for k, v in lib["usedBy"].items():
            have["usedBy"][k] = have["usedBy"].get(k, 0) + v
    into["libraries"] = sorted(libs.values(), key=lambda x: (-x["files"], x["name"]))
    into["librariesTotal"] = len(into["libraries"])
    into["declaredUnused"] += part["declaredUnused"]
