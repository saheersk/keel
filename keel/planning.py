"""Optional local evidence for capacity planning. Never copy a complete manifest."""

import json
import math
import re

import yaml

from . import system

# images that are infrastructure, not app servers: they become System view parts, not server sizes
_IMAGES = [
    ("cache", re.compile(r"(^|/)(redis|valkey|keydb|memcached|dragonfly)\b")),
    ("database", re.compile(r"(^|/)(mongo|postgres|postgis|mysql|mariadb|cockroach)")),
    ("proxy", re.compile(r"(^|/)(nginx|haproxy|traefik|envoy|caddy)\b")),
]


def _labels(raw):
    if isinstance(raw, list):
        return dict(str(x).split("=", 1) for x in raw if "=" in str(x))
    return raw if isinstance(raw, dict) else {}


def resources(doc):
    """(name, replicas, cpu, memory, image, labels) per workload in a Compose file or a Kubernetes object."""
    for name, service in (doc.get("services") or {}).items():
        service = service or {}
        deployment = service.get("deploy", {}) or {}
        limits = (deployment.get("resources", {}) or {}).get("limits", {}) or {}
        labels = {**_labels(service.get("labels")), **_labels(deployment.get("labels"))}
        yield name, deployment.get("replicas", service.get("scale", 1)), limits.get("cpus", service.get("cpus")), limits.get("memory", service.get("mem_limit")), str(service.get("image") or ""), labels
    if doc.get("kind") in {"Deployment", "StatefulSet"}:
        spec = doc["spec"]
        meta = {**_labels(doc.get("metadata", {}).get("labels")), **_labels(doc.get("metadata", {}).get("annotations"))}
        for container in spec["template"]["spec"]["containers"]:
            limits = container.get("resources", {}).get("limits", {})
            yield doc["metadata"]["name"] + "/" + container["name"], spec.get("replicas", 1), limits.get("cpu"), limits.get("memory"), str(container.get("image") or ""), meta


def parts(doc, found):
    """Load balancers, proxies, caches and databases an infra file shows, as numbers and kinds only."""
    if doc.get("kind") == "Ingress":
        found.setdefault("proxy", {"kind": "ingress"})
    if doc.get("kind") == "Service" and (doc.get("spec") or {}).get("type") == "LoadBalancer":
        found.setdefault("loadBalancer", {"kind": "cloud"})


def profiles(path, found=None):
    result = {}
    found = {} if found is None else found
    for doc in yaml.safe_load_all(path.read_text()):
        doc = doc or {}
        parts(doc, found)
        for name, replicas, cpu, memory, image, labels in resources(doc):
            if not re.fullmatch(r"[A-Za-z0-9_./-]{1,160}", name):
                raise ValueError
            infra = next((part for part, rx in _IMAGES if rx.search(image.lower().split(":")[0])), None)
            if infra:
                kind = re.split(r"[/:]", image.lower())[-2 if ":" in image else -1] if image else infra
                spec = found.setdefault(infra, {"kind": kind})
                if infra == "database" and isinstance(replicas, int) and replicas > 1:
                    spec["replicas"] = replicas
                continue
            if cpu is None or replicas == 0:
                continue
            cores = float(str(cpu).removesuffix("m")) / (1000 if str(cpu).endswith("m") else 1)
            if type(replicas) is not int or not 1 <= replicas <= 100000 or not 0 < cores <= 10000:
                raise ValueError
            key = "infra/" + name
            if key in result:
                raise ValueError
            result[key] = dict(
                cores=cores * replicas,
                workers=max(1, math.ceil(cores)) * replicas,
                replicas=replicas,
                memoryLimit=str(memory) if re.fullmatch(r"[0-9.]+[kKmMgGtTiIbB]*", str(memory)) else None,
            )
            # keel.server: dashboard.server.js (a Compose label or a Kubernetes annotation) sizes that one server
            server = labels.get("keel.server") or labels.get("keel/server")
            if isinstance(server, str) and re.fullmatch(r"[\w./-]{1,200}", server):
                result[key]["server"] = server
    if not result and not found:
        raise ValueError
    return result


def assign_servers(g):
    """Tie each server-sized profile to a server file: `server` in keel.json or a keel.server label, else an infra
    workload whose name shares a word with exactly one server file (infra/dashboard → dashboard.server.js)."""
    names = sorted({n["server"] for n in g["nodes"] if n.get("kind") == "endpoint" and n.get("server") and n.get("mounted") is not False}
                   | {x for x in g.get("servers", []) if isinstance(x, str)})
    profs = g["config"]["capacity"].get("profiles") or {}

    def find(want):
        hits = [s for s in names if s == want or s.endswith("/" + want) or s.rsplit("/", 1)[-1] == want]
        return hits[0] if len(hits) == 1 else None

    taken = set()
    for p in profs.values():
        if not isinstance(p, dict):
            continue
        want = p.get("server")
        if isinstance(want, str):
            p["server"] = find(want) or want
            p["serverMatch"] = "set"
            taken.add(p["server"])
    for key, p in profs.items():
        if not isinstance(p, dict) or p.get("server") or not key.startswith("infra/"):
            continue
        want = system.tokens(key.removeprefix("infra/"))
        scored = sorted(((len(want & system.tokens(s.rsplit("/", 1)[-1])), s) for s in names if s not in taken), reverse=True)
        if scored and scored[0][0] and (len(scored) == 1 or scored[1][0] < scored[0][0]):
            p["server"], p["serverMatch"] = scored[0][1], "name"
            taken.add(scored[0][1])


def curves(g, path):
    ids = {n["id"] for n in g["nodes"] if n["kind"] == "endpoint" and n.get("change") != "removed"}
    available = {"prod", "dev", *g["config"]["capacity"].get("profiles", {})}
    result = {}
    for row in json.loads(path.read_text()):
        nid, profile = row["id"], row["profile"]
        if nid not in ids or profile not in available:
            raise ValueError
        rps, ms, failure = (float(row[k]) for k in ("rps", "p95", "failureRate"))
        if not (0 < rps <= 1e9 and 0 <= ms <= 1e9 and 0 <= failure <= 1):
            raise ValueError
        result.setdefault(nid, {}).setdefault(profile, []).append(dict(rps=rps, p95=ms, fail=failure))
    if not result:
        raise ValueError
    for groups in result.values():
        for points in groups.values():
            points.sort(key=lambda x: x["rps"])
            if len(points) < 2 or len({x["rps"] for x in points}) != len(points):
                raise ValueError
    return result


def attach(g, infra=None, calibration=None):
    try:
        found = {}
        if infra:
            imported = profiles(infra, found)
            g["config"]["capacity"].setdefault("profiles", {}).update(imported)
        g["infra"] = system.infra({"infra": g["config"].get("infra") or {}}, found)
        assign_servers(g)
        if calibration:
            g["calibration"] = curves(g, calibration)
    except (OSError, yaml.YAMLError, ValueError, TypeError, KeyError, AttributeError, OverflowError) as e:
        raise RuntimeError("Check manifest CPU limits and workload names, or supply at least two distinct valid load points per endpoint and profile.") from e
