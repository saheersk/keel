"""Read structural fields only. No rendering, provider calls, or executing playbooks."""

import posixpath
import re

import hcl2


def terraform(out, text):
    data = hcl2.loads(text)
    resources = {}
    for block in data.get("resource", []):
        for kind, entries in block.items():
            for label, fields in entries.items():
                name = kind + "." + label
                resources[name] = (out.node("Terraform", name), fields)
    for name, (src, fields) in resources.items():
        for ref in set(re.findall(r"\b(\w+\.\w+)\b", str(fields))):
            if ref != name and ref in resources:
                out.link(src, resources[ref][0], "Resource reference", "", evidence="Inferred")


def playbook(out, plays):
    for play in plays:
        if not isinstance(play, dict) or "hosts" not in play:
            continue
        src = out.node("Ansible play", str(play.get("name") or out.file))
        for role in play.get("roles") or []:
            name = role.get("role") if isinstance(role, dict) else role
            if isinstance(name, str):
                out.link(src, out.node("Ansible role", name), "Runs role", "")


def doc(out, data, selectors):
    if isinstance(data, list):
        playbook(out, data)
        return
    if not isinstance(data, dict):
        return
    if "openapi" in data or "swagger" in data:
        for path, methods in (data.get("paths") or {}).items():
            if not isinstance(methods, dict):
                continue
            for method in methods:
                if method in {"get", "put", "post", "delete", "patch", "options", "head", "trace"}:
                    name = method.upper() + " " + str(path).split("?")[0]
                    src = out.node("OpenAPI", name)
                    for route in out.endpoints.get((out.repo, name), []):
                        out.link(src, out.unit(route), "Route match", "", evidence="Method + path")
    if "compose" in out.file.lower() and isinstance(data.get("services"), dict):
        for name, spec in data["services"].items():
            src = out.node("Compose", name)
            for dep in spec.get("depends_on") or []:
                out.link(src, out.node("Compose", dep, declared=False), "Depends on", "")
            if spec.get("build"):
                build = spec["build"]
                context = build if isinstance(build, str) else build.get("context", ".")
                dockerfile = build.get("dockerfile", "Dockerfile") if isinstance(build, dict) else "Dockerfile"
                if isinstance(context, str) and isinstance(dockerfile, str) and all(re.fullmatch(r"[\w./-]+", item) and not item.startswith("/") for item in (context, dockerfile)):
                    start = out.file.split("/", 1)[1] if out.multi else out.file
                    target = posixpath.normpath(posixpath.join(posixpath.dirname(start), context, dockerfile))
                    if not target.startswith("../"):
                        out.link(src, out.node("Dockerfile", target, declared=False), "Builds from", "")
    kind = data.get("kind")
    if data.get("apiVersion") and kind in {"Deployment", "StatefulSet", "DaemonSet", "Service", "Job", "CronJob", "Ingress"}:
        meta = data["metadata"]
        ns = str(meta.get("namespace", "default"))
        src = out.node("K8s " + kind, ns + "/" + meta["name"])
        spec = data.get("spec") or {}
        if type(spec.get("replicas")) is int:
            out.field(src, "Replicas", str(spec["replicas"]))
        labels = spec.get("template", {}).get("metadata", {}).get("labels")
        match = spec.get("selector") if kind == "Service" else labels
        if isinstance(match, dict) and match:
            selectors.append((out.repo, ns, kind, src, match, out.file))
    cfg = data.get("config") or data.get("spec", {}).get("config") or data
    if not isinstance(cfg, dict):
        return
    connector = str(cfg.get("connector.class", data.get("spec", {}).get("class", "")))
    if connector.startswith("io.debezium.connector."):
        src = out.node("Debezium", data.get("name") or data.get("metadata", {}).get("name") or out.file)
        from ..architecture import SNAPSHOT

        mode = str(cfg.get("snapshot.mode") or "initial")
        out.field(src, "Snapshot mode", mode + ("" if cfg.get("snapshot.mode") else " (default)") + " · " + SNAPSHOT.get(mode, "check the Debezium documentation"))
        prefix = cfg.get("topic.prefix")
        for table in str(cfg.get("table.include.list", "")).split(","):
            table = table.strip()
            if not re.fullmatch(r"[\w-]+\.[\w-]+", table):
                continue
            out.link(out.node("Table", table, declared=False), src, "Captures changes", "CDC")
            if prefix and ".postgresql." in connector and not cfg.get("transforms"):
                out.link(src, out.channel("Kafka", str(prefix) + "." + table), "Publishes changes", "Default topic naming", evidence="Inferred")


def match_services(out, selectors):
    for repo, ns, kind, src, match, file in selectors:
        if kind != "Service":
            continue
        out.file = file
        for other, namespace, target, dst, labels, _ in selectors:
            if (repo, ns) == (other, namespace) and target != "Service" and all(labels.get(k) == v for k, v in match.items()):
                out.link(src, dst, "Selects workloads", "Matching labels", evidence="Inferred")
