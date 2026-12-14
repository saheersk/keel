"""Read structural fields only. No rendering, provider calls, or executing playbooks."""

import posixpath
import re

import hcl2


def terraform(out, text):
    """Resources of one file. A module is a directory, so references are linked once every file in it is read."""
    data = hcl2.loads(text)
    module = out.modules[out.repo, posixpath.dirname(out.file)]
    for block in data.get("resource", []):
        for kind, entries in block.items():
            for label, fields in entries.items():
                name = kind + "." + label
                module.append((name, out.node("Terraform", name), fields, out.file))


def terraform_references(out):
    for (repo, _), module in out.modules.items():
        out.repo = repo
        resources = {name: src for name, src, _, _ in module}
        for name, src, fields, file in module:
            out.file = file
            for ref in set(re.findall(r"\b(\w+\.\w+)\b", str(fields))):
                if ref != name and ref in resources:
                    out.link(src, resources[ref], "Resource reference", "", evidence="Inferred")


def playbook(out, plays):
    for play in plays:
        if not isinstance(play, dict) or "hosts" not in play:
            continue
        src = out.node("Ansible play", str(play.get("name") or out.file))
        for role in play.get("roles") or []:
            name = role.get("role") if isinstance(role, dict) else role
            if isinstance(name, str):
                out.link(src, out.node("Ansible role", name), "Runs role", "")


def resolve(data, item, depth=0):
    """Follow local $ref pointers (#/components/... or #/definitions/...)."""
    while isinstance(item, dict) and isinstance(item.get("$ref"), str) and item["$ref"].startswith("#/") and depth < 10:
        node = data
        for part in item["$ref"][2:].split("/"):
            node = node.get(part) if isinstance(node, dict) else None
        item, depth = node, depth + 1
    return item if isinstance(item, dict) else {}


def schema_type(data, schema):
    if isinstance(schema, dict) and isinstance(schema.get("$ref"), str):
        return schema["$ref"].rsplit("/", 1)[-1]
    schema = resolve(data, schema)
    if schema.get("type") == "array":
        return schema_type(data, schema.get("items")) + "[]"
    return str(schema.get("type") or "object")


def properties(data, schema, depth=0):
    """Top-level properties of a JSON schema and the required ones, through allOf."""
    schema = resolve(data, schema)
    props = {k: v for k, v in (schema.get("properties") or {}).items() if isinstance(k, str)}
    required = {x for x in schema.get("required") or [] if isinstance(x, str)}
    for part in schema.get("allOf") or [] if depth < 5 else []:
        more, need = properties(data, part, depth + 1)
        props.update(more)
        required |= need
    return props, required


def body_schema(data, holder):
    content = resolve(data, holder).get("content")
    if isinstance(content, dict) and content:
        return resolve(data, content.get("application/json") or next(iter(content.values()))).get("schema")
    return holder.get("schema") if isinstance(holder, dict) else None


def operation(out, src, data, shared, op):
    """Request inputs and response fields by name and type. Examples and defaults are never kept."""
    for param in [resolve(data, x) for x in list(shared) + list(op.get("parameters") or [])]:
        where, name = param.get("in"), param.get("name")
        if not isinstance(name, str) or not isinstance(where, str):
            continue
        if where == "body":  # Swagger 2
            props, need = properties(data, param.get("schema"))
            for prop, spec in props.items():
                out.field(src, "body " + prop, schema_type(data, spec) + (" · required" if prop in need else ""))
            continue
        required = param.get("required") is True or where == "path"
        out.field(src, where + " " + name, schema_type(data, param.get("schema") or param) + (" · required" if required else ""))
    props, need = properties(data, body_schema(data, resolve(data, op.get("requestBody"))))
    for prop, spec in props.items():
        out.field(src, "body " + prop, schema_type(data, spec) + (" · required" if prop in need else ""))
    responses = op.get("responses") if isinstance(op.get("responses"), dict) else {}
    ok = next((resolve(data, v) for k, v in sorted(responses.items(), key=lambda kv: str(kv[0])) if str(k).startswith("2")), {})
    props, _ = properties(data, body_schema(data, ok))
    for prop, spec in props.items():
        out.field(src, "response " + prop, schema_type(data, spec))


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
                    if isinstance(methods[method], dict):
                        operation(out, src, data, methods.get("parameters") or [], methods[method])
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


def chart_documents(text, defaults):
    """Read static chart metadata without invoking Helm, plugins or template functions."""
    import yaml

    def literal(match):
        if re.search(r"(?i)secret|token|key|password|credential|passphrase", match[1]):
            return match[0]
        value = defaults
        for part in match[1].split("."):
            value = value.get(part) if isinstance(value, dict) else None
        if isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}", value):
            return value
        return match[0]

    for document in re.split(r"(?m)^---[ \t]*(?:#.*)?$", text):
        if not document.strip():
            continue
        # Pod internals are irrelevant to selector matching. Never infer a
        # partial selector by dropping a conditional label or unresolved name.
        header = re.split(r"(?m)^    spec:[ \t]*$", document, maxsplit=1)[0]
        header = re.sub(r"{{\s*\.Values\.([\w.-]+)\s*(?:\|\s*quote\s*)?}}", literal, header)
        if "{{" in header:
            # A conditional service type after the selector cannot change its labels.
            before, _, after = header.partition("{{")
            if not re.fullmatch(r"\s*if [^{}]+}}\s*type: \w+\s*{{\s*else\s*}}\s*type: \w+\s*{{\s*end\s*}}\s*", after):
                raise ValueError("Dynamic chart metadata")
            header = before
        data = yaml.safe_load(header)
        if isinstance(data, dict) and data.get("kind") in {"Deployment", "StatefulSet", "DaemonSet", "Service", "Job"}:
            yield data
