"""Separate topology graph. Inferred links must never count as test coverage or proven runtime calls."""

import json
import re
import tempfile
from collections import defaultdict
from pathlib import Path

import yaml

from . import cache, config, git, journeys
from .analyzers import workspace
from .analyzers.python import SKIP_DIRS

OMIT = cache.NOT_READ | (SKIP_DIRS - {"migrations"}) | {"vendor"}


class Map:
    def __init__(self, g, roots):
        self.items = {}
        self.edges = {}
        self.warnings = []
        self.endpoints = defaultdict(list)
        self.files = defaultdict(list)
        self.uses = []
        self.multi = len(roots) > 1
        self.file = ""
        self.repo = ""
        self.by_id = {}
        for n in g["nodes"]:
            if n.get("change") == "removed":
                continue
            self.by_id[n["id"]] = n
            if n.get("file"):
                self.files[n["file"]].append(n)
            if n["kind"] == "endpoint":
                self.endpoints[n.get("repo") or roots[0].name, n["name"]].append(n)
        for root in roots:
            self.node("Repository", root.name, scope=root.name)
        for edge in g["edges"]:
            a, b = [self.by_id.get(edge[k]) for k in ("source", "target")]
            if a and b and a.get("repo") and b.get("repo") and a["repo"] != b["repo"]:
                self.file = a.get("file", "")
                self.link(self.unit(a), self.unit(b), edge["kind"], "", edge.get("line"), "Code map")
        self.file = ""

    def node(self, kind, name, line=None, declared=True, scope=None, unit=None):
        repo = self.repo if scope is None else scope
        # Compose files can represent unrelated environments with identical service names.
        namespace = self.file if kind in {"Compose", "tRPC"} else ""
        key = json.dumps([repo, kind, str(name), namespace], separators=(",", ":"))
        if key not in self.items or (declared and not self.items[key]["declared"]):
            self.items[key] = dict(
                id=key, repo=repo, kind=kind, name=str(name), file=self.file, line=line, declared=declared, fields=self.items.get(key, {}).get("fields", {}), unit=unit
            )
        return key

    def field(self, key, name, value):
        fields = self.items[key]["fields"]
        fields[name] = " · ".join(dict.fromkeys(filter(None, [fields.get(name), value])))

    def unit(self, n):
        prev = self.file
        self.file = n.get("file", "")
        key = self.node("Code", n["id"], n.get("line"), scope=n.get("repo") or self.repo, unit=n["id"])
        self.items[key]["name"] = n["name"]
        self.file = prev
        return key

    def source(self, line):
        choices = [n for n in self.files[self.file] if (n.get("line") or 1) <= line <= (n.get("endLine") or n.get("line") or 1)]
        if choices:
            return self.unit(min(choices, key=lambda n: (n.get("endLine") or line) - (n.get("line") or 1)))
        return self.node("Source", self.file, line)

    def link(self, a, b, kind, detail, line=None, evidence="Declared"):
        self.edges[a, b, kind, detail, self.file, line] = dict(source=a, target=b, kind=kind, detail=detail, file=self.file, line=line, evidence=evidence)

    def channel(self, kind, name):
        return self.node(kind, name, scope="", declared=False)

    def event(self, kind, name, line, consume):
        if not name or not re.fullmatch(r"[\w.-]{1,249}", name):
            return
        a, b = self.source(line), self.channel(kind, name)
        self.link(b if consume else a, a if consume else b, "Consumed by" if consume else "Publishes", "", line, "Literal name")

    def use(self, kind, name, line):
        self.uses.append((self.repo, self.file, self.source(line), kind, name, line))

    def storage(self, edges, default):
        tables = {(x["repo"], x["name"]): x["id"] for x in self.items.values() if x["kind"] == "Table" and x["declared"]}
        for edge in edges:
            if edge["kind"] not in {"reads", "writes"}:
                continue
            a, b = [self.by_id.get(edge[key]) for key in ("source", "target")]
            if not a or not b or b["kind"] != "table":
                continue
            self.repo = a.get("repo") or default
            target = tables.get((self.repo, b["name"]))
            if target:
                self.file = a.get("file", "")
                self.link(self.unit(a), target, edge["kind"].capitalize(), "", edge.get("line"), "Code map")

    def resolve(self):
        definitions = defaultdict(list)
        for x in self.items.values():
            if x["declared"]:
                definitions[x["kind"], x["name"]].append(x["id"])
        for repo, file, src, kind, name, line in self.uses:
            self.repo, self.file = repo, file
            hits = definitions[kind, name]
            dst = hits[0] if len(hits) == 1 else self.node(kind + " reference", name, line, declared=False)
            self.link(src, dst, "Calls", "", line, "Inferred" if len(hits) == 1 else "Unresolved")
        # Summarize cross-repository evidence without turning name matches into runtime calls.
        repos = {item["repo"]: item["id"] for item in self.items.values() if item["kind"] == "Repository"}
        channels = defaultdict(lambda: [set(), set()])
        connections = set()
        for edge in self.edges.values():
            a, b = self.items[edge["source"]], self.items[edge["target"]]
            if a["repo"] and b["repo"] and a["repo"] != b["repo"]:
                connections.add((a["repo"], b["repo"], edge["kind"], edge["evidence"]))
            if a["repo"] and not b["repo"]:
                channels[b["id"]][0].add(a["repo"])
            if b["repo"] and not a["repo"]:
                channels[a["id"]][1].add(b["repo"])
        for key, (senders, readers) in channels.items():
            for a in senders:
                for b in readers - {a}:
                    connections.add((a, b, self.items[key]["name"], "Shared channel name"))
        self.file = ""
        for a, b, detail, evidence in sorted(connections):
            self.link(repos[a], repos[b], "Cross-repository", detail, evidence=evidence)
        return dict(resources=list(self.items.values()), links=list(self.edges.values()), warnings=self.warnings)


def scan(out, root, selectors):
    from graphql import GraphQLError
    from lark.exceptions import LarkError
    from sqlglot.errors import SqlglotError

    from .analyzers import contracts, manifests, schema

    excluded = tuple(config.load(root).get("exclude", []))
    for directory, dirs, files in workspace.walk(root):
        folder = Path(directory)
        dirs[:] = sorted(d for d in dirs if d not in OMIT and not d.startswith(".") and not (folder / d).is_symlink())
        for filename in sorted(files):
            path = folder / filename
            rel = path.relative_to(root).as_posix()
            if rel.startswith(excluded) or path.is_symlink():
                continue
            suffix = path.suffix.lower()
            if suffix not in {".sql", ".proto", ".graphql", ".gql", ".yaml", ".yml", ".json", ".tf", ".py", ".ts", ".js", ".tsx", ".mjs", ".jsx"} and not filename.startswith(
                "Dockerfile"
            ):
                continue
            out.file = (out.repo + "/" if out.multi else "") + rel
            try:
                if path.stat().st_size > 2_000_000:
                    out.warnings.append(out.file)
                    continue
                text = path.read_text(encoding="utf-8")
                if filename.startswith("Dockerfile"):
                    for i, row in enumerate(text.splitlines(), 1):
                        if re.match(r"(?i)^\s*FROM\s+", row):
                            out.field(out.node("Dockerfile", rel, i), "Stage " + str(i), "Build stage")
                elif suffix == ".sql":
                    schema.sql(out, text)
                elif suffix == ".tf":
                    manifests.terraform(out, text)
                elif suffix in {".graphql", ".gql"}:
                    contracts.graphql(out, text)
                elif suffix == ".proto":
                    contracts.proto(out, text)
                elif suffix in {".yaml", ".yml", ".json"}:
                    if not re.search(r"openapi|swagger|apiVersion|connector\.class|hosts|debezium|services", text):
                        continue
                    for data in yaml.safe_load_all(text):
                        manifests.doc(out, data, selectors)
                elif suffix == ".py":
                    if "__tablename__" in text:
                        schema.sqlalchemy(out, text)
                    if any(x in text for x in ("kafka", "basic_publish", "basic_consume", "queue_bind")):
                        contracts.python_events(out, text)
                elif any(x in text for x in ("topic", "consume", "sendToQueue", "publish", "rocedure", "trpc", "api.")):
                    contracts.javascript(out, text)
            except (SyntaxError, SqlglotError, GraphQLError, LarkError, yaml.YAMLError, OSError, ValueError, TypeError, AttributeError, KeyError, RecursionError):
                out.warnings.append(out.file)


def attach(g, roots, head, locks):
    try:
        from .analyzers import contracts, schema  # noqa: F401
        from .analyzers.manifests import match_services
    except ImportError as e:
        raise RuntimeError("--architecture needs three more packages: pip install 'sqlglot>=27,<30' 'graphql-core>=3.2,<3.3' 'python-hcl2>=7,<8' "
                           "(in a Keel checkout: pip install -e '.[architecture]')") from e
    out = Map(g, roots)
    selectors = []
    refs = dict(pair.split("=", 1) for pair in head.split(",")) if head and "=" in head and len(roots) > 1 else {}
    for root in roots:
        out.repo = root.name
        if head:
            with tempfile.TemporaryDirectory() as tmp:
                git.extract_ref(root, refs.get(root.name, head), Path(tmp))
                scan(out, Path(tmp), selectors)
        else:
            scan(out, root, selectors)
    match_services(out, selectors)
    out.storage(g["edges"], roots[0].name)
    if locks:
        import_locks(out, locks, {x.name for x in roots})
    g["architecture"] = out.resolve()
    g["architecture"]["journeys"] = journeys.summarize(g)


def import_locks(out, path, repos):
    try:
        rows = json.loads(path.read_text())
        if not isinstance(rows, list):
            raise ValueError
        out.file = "Imported snapshot"
        for row in rows:
            out.repo = row["repo"]
            name = row["table"]
            wait = row["wait_ms"]
            if out.repo not in repos or not re.fullmatch(r"[\w.]+", name) or type(wait) is not int or wait < 0:
                raise ValueError
            ids = [row[key] for key in ("waiting_pid", "blocking_pid")]
            if any(type(pid) is not int or pid <= 0 for pid in ids):
                raise ValueError
            a, b = [out.node("Session", str(pid)) for pid in ids]
            out.link(a, b, "Blocked by", str(wait) + " ms · " + name, evidence="Snapshot")
            out.link(a, out.node("Table", name, declared=False), "Waiting on", str(wait) + " ms", evidence="Snapshot")
    except (KeyError, ValueError, TypeError, OSError) as exc:
        raise RuntimeError("Invalid lock snapshot. Supply repo, table, wait_ms, waiting_pid and blocking_pid.") from exc
