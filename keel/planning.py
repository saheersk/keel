"""Optional local evidence for capacity planning. Never copy a complete manifest."""

import json
import math
import re

import yaml


def resources(doc):
    for name, service in (doc.get("services") or {}).items():
        service = service or {}
        deployment = service.get("deploy", {})
        limits = deployment.get("resources", {}).get("limits", {})
        yield name, deployment.get("replicas", service.get("scale", 1)), limits.get("cpus", service.get("cpus")), limits.get("memory", service.get("mem_limit"))
    if doc.get("kind") in {"Deployment", "StatefulSet"}:
        spec = doc["spec"]
        for container in spec["template"]["spec"]["containers"]:
            limits = container.get("resources", {}).get("limits", {})
            yield doc["metadata"]["name"] + "/" + container["name"], spec.get("replicas", 1), limits.get("cpu"), limits.get("memory")


def profiles(path):
    result = {}
    for doc in yaml.safe_load_all(path.read_text()):
        for name, replicas, cpu, memory in resources(doc or {}):
            if not re.fullmatch(r"[A-Za-z0-9_./-]{1,160}", name):
                raise ValueError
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
    if not result:
        raise ValueError
    return result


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
        if infra:
            imported = profiles(infra)
            g["config"]["capacity"].setdefault("profiles", {}).update(imported)
        if calibration:
            g["calibration"] = curves(g, calibration)
    except (OSError, yaml.YAMLError, ValueError, TypeError, KeyError, AttributeError, OverflowError) as e:
        raise RuntimeError("Check manifest CPU limits and workload names, or supply at least two distinct valid load points per endpoint and profile.") from e
