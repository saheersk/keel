"""Opt-in, offline Helm rendering and structural environment comparisons."""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

import yaml

WORKLOADS = {"Deployment", "StatefulSet", "DaemonSet", "Job"}


def inventory(text, namespace="default"):
    """Keep workload identities, not raw YAML, image locations, labels or secrets."""
    resources, selectors, pods = {}, {}, {}
    for obj in yaml.safe_load_all(text):
        if not obj or not isinstance(obj, dict):
            continue
        kind = obj.get("kind")
        if kind not in WORKLOADS | {"Service"}:
            continue
        meta, spec = obj["metadata"], obj.get("spec") or {}
        ns = meta.get("namespace") or namespace
        key = f"{ns}/{kind}/{meta['name']}"
        if key in resources or not re.fullmatch(r"[\w.-]+/[A-Za-z]+/[\w.-]+", key):
            raise ValueError
        if kind == "Service":
            shape = {k: spec.get(k) for k in ("ports", "type", "selector")}
            selectors[key] = spec.get("selector") or {}
        else:
            template = spec["template"]
            pods[key] = template.get("metadata", {}).get("labels", {})
            shape = {"labels": pods[key], "replicas": spec.get("replicas", 1),
                     "containers": [{k: c.get(k) for k in ("name", "image", "resources", "ports")} for c in template["spec"]["containers"]]}
        resources[key] = {k: hashlib.sha256(json.dumps(v, sort_keys=True).encode()).digest() for k, v in shape.items()}
    edges = [(s, w) for s, labels in selectors.items() if labels for w, pod in pods.items()
             if s.split("/")[0] == w.split("/")[0] and labels.items() <= pod.items()]
    if not resources:
        raise ValueError
    return resources, edges


def render(chart, values, namespace):
    chart = Path(chart).resolve()
    if not (chart / "Chart.yaml").is_file() or any(p.is_symlink() for p in chart.rglob("*")):
        raise RuntimeError("Choose an unpacked Helm chart without symbolic links.")
    with tempfile.TemporaryDirectory() as tmp:
        cmd = ["helm", "template", "keel", str(chart), "--namespace", namespace, "--include-crds"]
        for path in values:
            cmd.extend(["-f", str(path.resolve(strict=True))])
        run = subprocess.run(cmd, capture_output=True, timeout=60, cwd=tmp, env={"PATH": os.environ["PATH"], "HOME": tmp, "KUBECONFIG": os.devnull})
        if run.returncode:
            raise RuntimeError("Helm rendering failed. Check the chart, local dependencies and values. Output withheld to protect secrets.")
        return run.stdout.decode()


def compare(left, right):
    result = []
    for key in sorted(left.keys() | right.keys()):
        if key not in left or key not in right:
            result.append(dict(resource=key, change="added" if key in right else "removed"))
        else:
            fields = sorted(k for k, v in left[key].items() if right[key].get(k) != v)
            if fields:
                result.append(dict(resource=key, change=", ".join(fields)))
    return result


def environments(chart, overlays, deployed, namespace):
    if not chart and not overlays and not deployed:
        return []
    if not chart or not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", namespace):
        raise RuntimeError("Supply --helm-chart and a valid --namespace.")
    try:
        groups, observed = {}, {}
        for items, target in [(overlays, groups), (deployed, observed)]:
            for spec in items or []:
                name, path = spec.split("=", 1)
                if not path or not re.fullmatch(r"[\w.-]+", name) or name == "defaults" and target is groups:
                    raise ValueError
                target.setdefault(name, []).append(Path(path))
        if observed.keys() - (groups.keys() | {"defaults"}) or any(len(v) != 1 for v in observed.values()):
            raise ValueError
        result = []
        for name, paths in {"defaults": [], **groups}.items():
            resources, edges = inventory(render(chart, paths, namespace), namespace)
            if name == "defaults":
                baseline = resources
            drift = None
            if name in observed:
                actual, _ = inventory(observed[name][0].read_text(), namespace)
                drift = compare(resources, actual)
            result.append(dict(name=name, resources=sorted(resources), edges=edges, differences=compare(baseline, resources), drift=drift))
        return result
    except (OSError, AttributeError, ValueError, KeyError, TypeError, yaml.YAMLError, subprocess.TimeoutExpired):
        raise RuntimeError("Check the Helm CLI, local values, NAME=FILE pairs and workload manifests. No raw output is shown.") from None
