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
        self.keys = defaultdict(dict)  # table id -> {columns: (kind, index name)}
        self.index_names = {}
        self.fks = []
        self.findings = {}
        self.corrections = dict(confirmed=0, ignored=0, hidden=0, unmatched=[])
        self.transactions = []
        self.migrations = []  # statements a deploy runs: compared between two commits to find risky ones
        self.renamed = {}  # (table id, old column) -> new column
        self.modules = defaultdict(list)  # Terraform resources by (repo, directory)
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
        key = a, b, kind, detail, self.file, line
        self.edges.setdefault(key, dict(source=a, target=b, kind=kind, detail=detail, file=self.file, line=line, evidence=evidence))
        return self.edges[key]

    # Schema state. SQL files are read in natural order, so migrations apply in sequence.
    def key(self, table, columns, kind, name=""):
        if columns:
            self.keys[table][tuple(columns)] = (kind, name)
            if name:
                self.index_names[name] = (table, tuple(columns))

    def foreign_key(self, edge, table, columns):
        self.fks.append((edge, table, tuple(columns)))

    def drop_field(self, table, name):
        self.items[table]["fields"].pop(name, None)
        self.keys[table] = {k: v for k, v in self.keys[table].items() if name not in k}

    def rename_field(self, table, old, new):
        fields = self.items[table]["fields"]
        if old in fields:
            fields[new] = fields.pop(old)
        self.renamed[table, old] = new
        self.keys[table] = {tuple(new if c == old else c for c in k): v for k, v in self.keys[table].items()}

    def retype_field(self, table, name, kind):
        fields = self.items[table]["fields"]
        if name in fields:
            fields[name] = " · ".join([kind, *fields[name].split(" · ")[1:]])

    def migration(self, kind, table, column, line):
        self.migrations.append(dict(kind=kind, table=table, column=column, file=self.file, line=line))

    def drop_table(self, name, line):
        key = self.node("Table", name, line, declared=False)
        item = self.items[key]
        item.update(declared=False, fields={}, dropped=self.file + ":" + str(line))
        self.keys.pop(key, None)
        return key

    def rename_table(self, table, name, line):
        old = self.items[table]
        new = self.node("Table", name, line)
        self.items[new]["fields"].update(old["fields"])
        self.keys[new].update(self.keys.pop(table, {}))
        self.drop_table(old["name"], line)
        self.items[table]["dropped"] += " · renamed to " + name

    def drop_index(self, name):
        if name in self.index_names:
            table, columns = self.index_names.pop(name)
            self.keys[table].pop(columns, None)

    def finding(self, kind, resource, title, detail, file="", line=None, evidence="Declared", part=""):
        """Ids stay stable when wording changes, so a team can hide one in keel.json."""
        item = self.items[resource]
        ident = ":".join(filter(None, [kind, item["repo"] or "-", item["name"], part]))
        self.findings.setdefault(ident, dict(id=ident, kind=kind, resource=resource, title=title, detail=detail, file=file, line=line, evidence=evidence))

    def channel(self, kind, name):
        return self.node(kind, name, scope="", declared=False)

    def event(self, kind, name, line, consume):
        if not name or not re.fullmatch(r"[\w.-]{1,249}", name):
            return None
        a, b = self.source(line), self.channel(kind, name)
        return self.link(b if consume else a, a if consume else b, "Consumed by" if consume else "Publishes", "", line, "Literal name")

    def groups(self, consumed, names):
        """One consumer group literal in a file names the group for every subscription in it."""
        if len(names) == 1:
            group = next(iter(names))
            for edge in filter(None, consumed):
                edge["detail"] = edge["detail"] or "group " + group

    def use(self, kind, name, line):
        self.uses.append((self.repo, self.file, self.source(line), kind, name, line))

    def storage(self, edges, default):
        tables = {(x["repo"], x["name"]): x["id"] for x in self.items.values() if x["kind"] == "Table" and x["declared"] and not x.get("dropped")}
        for edge in edges:
            if edge["kind"] not in {"reads", "writes"} or edge.get("change") == "removed":
                continue
            a, b = [self.by_id.get(edge[key]) for key in ("source", "target")]
            if not a or not b or b["kind"] != "table":
                continue
            self.repo = a.get("repo") or default
            target = tables.get((b.get("repo") or self.repo, b["name"]))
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

    def correct(self, rules):
        """Team corrections from keel.json: confirm or ignore a relationship by name, hide a finding by id."""
        for rule in rules.get("confirm", []) + rules.get("ignore", []):
            if isinstance(rule, str):
                continue
            ignore = rule in rules.get("ignore", [])
            hits = [k for k, e in self.edges.items() if self.items[e["source"]]["name"] == rule.get("from") and self.items[e["target"]]["name"] == rule.get("to")
                    and rule.get("kind") in (None, e["kind"])]
            for k in hits:
                if ignore:
                    del self.edges[k]
                else:
                    self.edges[k].update(was=self.edges[k]["evidence"], evidence="Confirmed by team")
            self.corrections["ignored" if ignore else "confirmed"] += len(hits)
            if not hits:
                self.corrections["unmatched"].append(" → ".join(str(rule.get(x, "?")) for x in ("from", "to")) + (" · " + rule["kind"] if rule.get("kind") else ""))

    def hide(self, rules):
        for ident in [x for x in rules.get("ignore", []) if isinstance(x, str)]:
            if self.findings.pop(ident, None):
                self.corrections["hidden"] += 1
            else:
                self.corrections["unmatched"].append(ident)

    def result(self):
        findings = sorted(self.findings.values(), key=lambda f: (ORDER.index(f["kind"]), f["id"]))
        for edge in self.edges.values():
            evidence = edge["evidence"]
            edge["confidence"] = (100 if evidence in {"Snapshot", "Confirmed by team"} else
                                  35 if evidence in {"Naming convention", "Unresolved"} else
                                  65 if evidence in {"Inferred", "Shared channel name", "Code map"} else 90)
        return dict(transactions=self.transactions, resources=list(self.items.values()), links=list(self.edges.values()), warnings=self.warnings, findings=findings, corrections=self.corrections,
                    migrations=self.migrations, renamed=[dict(table=t, old=o, new=n) for (t, o), n in self.renamed.items()])


ORDER = ["Foreign key without index", "Dead-letter never read", "No consumer", "No publisher", "Only in database", "Not in database export"]
DEAD = re.compile(r"(?i)^(.+?)[._-](dlq|dlt|dead[._-]?letters?)$")
RETRY = re.compile(r"(?i)^(.+?)[._-]retry(?:[._-]?\d+)?$")
SNAPSHOT = {
    "initial": "snapshot, then stream", "always": "snapshot on every start, then stream", "never": "stream only",
    "no_data": "stream only", "initial_only": "snapshot only, no stream", "when_needed": "snapshot when offsets are missing, then stream",
    "recovery": "rebuild history, then stream", "configuration_based": "set by snapshot.mode.configuration.based.*", "custom": "custom implementation",
}


def finish_schema(out):
    """Relationship type from keys, and foreign keys that PostgreSQL would scan without an index."""
    for table, keys in out.keys.items():
        fields = out.items[table]["fields"]
        out.items[table]["indexes"] = [dict(columns=list(cols), kind=kind, name=name) for cols, (kind, name) in sorted(keys.items())]
        for cols, (kind, _) in keys.items():
            if len(cols) == 1 and cols[0] in fields and kind in {"index", "unique index"} and "indexed" not in fields[cols[0]]:
                fields[cols[0]] += " · " + ("unique" if kind == "unique index" else "indexed")
    live = {id(e) for e in out.edges.values()}
    for edge, table, cols in out.fks:
        item = out.items[table]
        if not item["declared"] or id(edge) not in live:
            continue
        keys = out.keys.get(table, {})
        one = any(set(k) == set(cols) and kind != "index" for k, (kind, _) in keys.items())
        edge["detail"] += " · " + ("one-to-one" if one else "many-to-one")
        if not any(set(k[: len(cols)]) == set(cols) for k in keys):
            out.finding("Foreign key without index", table, "Foreign key with no index on " + ", ".join(cols),
                        ", ".join(cols) + " → " + out.items[edge["target"]]["name"] + ". Deletes and key updates on the parent table scan this table and hold locks longer.",
                        edge["file"], edge["line"], edge["evidence"], ",".join(cols))


def finish_messaging(out):
    channels = {(x["kind"], x["name"]): x["id"] for x in out.items.values() if not x["repo"] and x["kind"] in {"Kafka", "Rabbit queue", "Rabbit exchange"}}
    for (kind, name), key in list(channels.items()):
        for pattern, role, verb in ((DEAD, "Dead-letter", "Dead-letters to"), (RETRY, "Retry", "Retries through")):
            m = pattern.match(name)
            if m:
                out.field(key, "Role", role)
                base = channels.get((kind, m[1]))
                if base:
                    out.file = ""
                    out.link(base, key, verb, "", evidence="Naming convention")
    for e in out.edges.values():
        if e["kind"] == "Dead-letters to" and e["evidence"] != "Naming convention":
            out.field(e["target"], "Role", "Dead-letter")
    incoming, outgoing = defaultdict(list), defaultdict(list)
    for e in out.edges.values():
        incoming[e["target"]].append(e)
        outgoing[e["source"]].append(e)
    for (kind, name), key in channels.items():
        if kind == "Rabbit exchange":
            continue
        fed = [e for e in incoming[key] if e["kind"] in {"Publishes", "Publishes changes", "Binds queue", "Dead-letters to", "Retries through"}]
        read = [e for e in outgoing[key] if e["kind"] == "Consumed by"]
        if not fed and not read:
            continue
        where = (fed or read)[0]
        dead = "Dead-letter" in out.items[key]["fields"].get("Role", "")
        if fed and not read:
            title = "Dead-letter messages are never read" if dead else "Published, with no consumer in these repositories"
            out.finding("Dead-letter never read" if dead else "No consumer", key, title,
                        name + (" collects failed messages, but nothing here reads them." if dead else ". A consumer may live in a repository that is not mapped."),
                        where["file"], where["line"], where["evidence"])
        if read and not fed:
            out.finding("No publisher", key, "Consumed, with no publisher in these repositories",
                        name + ". The producer may be another service, a CDC connector with renamed topics, or a removed feature.", where["file"], where["line"], where["evidence"])


def import_catalog(out, path, repos):
    """Compare a read-only information_schema export with the tables declared in source."""
    try:
        rows = json.loads(path.read_text())
        if not isinstance(rows, list):
            raise ValueError
        seen = defaultdict(lambda: defaultdict(dict))
        for row in rows:
            repo = row.get("repo") or (next(iter(repos)) if len(repos) == 1 else None)
            name, column = row["table"], row["column"]
            if repo not in repos or not all(isinstance(x, str) and re.fullmatch(r"[\w.$]+", x) for x in (name, column)):
                raise ValueError
            seen[repo][name if "." in name else "public." + name][column] = str(row.get("type") or "")[:60]
    except (KeyError, ValueError, TypeError, AttributeError, OSError) as exc:
        raise RuntimeError("Invalid schema catalog. Supply a JSON array of rows with table, column, an optional type, and repo when mapping several repositories.") from exc
    out.file = "Database export"
    for repo, tables in seen.items():
        out.repo = repo
        code = {}
        for x in out.items.values():
            if x["repo"] == repo and x["kind"] == "Table" and x["declared"]:
                code[x["name"] if "." in x["name"] else "public." + x["name"]] = x["id"]
        for name, columns in sorted(tables.items()):
            key = code.get(name)
            if not key:
                key = out.node("Table", name, declared=False)
                out.items[key]["database"] = "Only in database export"
                for column, kind in columns.items():
                    out.field(key, column, kind)
                out.finding("Only in database", key, "Table only in the database", name + " has no CREATE TABLE or model in these repositories.", "Database export")
                continue
            item = out.items[key]
            item["database"] = "Matches database export"
            for column, kind in columns.items():
                if column not in item["fields"]:
                    out.field(key, column, (kind or "column") + " · only in database")
                    out.finding("Only in database", key, "Column only in the database", name + "." + column + " is missing from source.", "Database export", part=column)
            for column in list(item["fields"]):
                if column not in columns and "only in database" not in item["fields"][column]:
                    item["fields"][column] += " · not in database"
                    out.finding("Not in database export", key, "Column not in the database", name + "." + column + " is declared in source but missing from the export.",
                                item["file"], item["line"], part=column)
        for name, key in code.items():
            if name not in tables:
                out.items[key]["database"] = "Not in database export"
                out.finding("Not in database export", key, "Table not in the database", name + " is declared in source but missing from the export. A migration may not have run.", out.items[key]["file"], out.items[key]["line"])


def natural(name):
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", name)]


def scan(out, root, selectors):
    from graphql import GraphQLError
    from lark.exceptions import LarkError
    from sqlglot.errors import SqlglotError

    from .analyzers import contracts, manifests, schema

    chart_defaults = {}
    excluded = tuple(config.load(root).get("exclude", []))
    for directory, dirs, files in workspace.walk(root):
        folder = Path(directory)
        dirs[:] = sorted(d for d in dirs if d not in OMIT and not d.startswith(".") and not (folder / d).is_symlink())
        for filename in sorted(files, key=natural):
            path = folder / filename
            rel = path.relative_to(root).as_posix()
            if rel.startswith(excluded) or path.is_symlink():
                continue
            suffix = path.suffix.lower()
            if suffix not in {".sql", ".go", ".proto", ".graphql", ".gql", ".yaml", ".yml", ".json", ".tf", ".py", ".ts", ".js", ".tsx", ".mjs", ".jsx"} and not filename.startswith(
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
                    docs = yaml.safe_load_all(text)
                    if "{{" in text and "templates" in path.relative_to(root).parts:
                        chart = next(a.parent for a in path.parents if a.name == "templates")
                        values = chart / "values.yaml"
                        if values not in chart_defaults:
                            allowed = not values.relative_to(root).as_posix().startswith(excluded)
                            if allowed and not values.is_symlink() and values.is_file() and values.stat().st_size <= 2_000_000:
                                chart_defaults[values] = yaml.safe_load(values.read_text(encoding="utf-8"))
                            else:
                                chart_defaults[values] = {}
                        docs = manifests.chart_documents(text, chart_defaults[values])
                    for data in docs:
                        manifests.doc(out, data, selectors)
                elif suffix == ".go":
                    if "amqp" in text:
                        contracts.go_messages(out, text)
                elif suffix == ".py":
                    if "__tablename__" in text or "sqlmodel" in text:
                        schema.sqlalchemy(out, text)
                    if any(x in text for x in ("create_index", "create_unique_constraint", "add_column")):
                        schema.alembic(out, text)
                    if any(x in text for x in ("kafka", "Kafka", "basic_publish", "basic_consume", "queue_bind", "queue_declare")):
                        contracts.python_events(out, text)
                elif any(x in text for x in ("topic", "consume", "sendToQueue", "publish", "assertQueue", "rocedure", "trpc", "api.")):
                    contracts.javascript(out, text)
            except (SyntaxError, SqlglotError, GraphQLError, LarkError, yaml.YAMLError, OSError, ValueError, TypeError, AttributeError, KeyError, RecursionError):
                out.warnings.append(out.file)


def build(g, roots, ref, locks=None, catalog=None):
    """The architecture map of one commit (ref) or of the working tree (ref=None)."""
    from .analyzers.manifests import match_services, terraform_references

    out = Map(g, roots)
    selectors = []
    refs = dict(pair.split("=", 1) for pair in ref.split(",")) if ref and "=" in ref and len(roots) > 1 else {}
    for root in roots:
        out.repo = root.name
        if ref:
            with tempfile.TemporaryDirectory() as tmp:
                git.extract_ref(root, refs.get(root.name, ref), Path(tmp))
                scan(out, Path(tmp), selectors)
        else:
            scan(out, root, selectors)
    match_services(out, selectors)
    terraform_references(out)
    out.storage(g["edges"], roots[0].name)
    if locks:
        import_locks(out, locks, {x.name for x in roots})
    rules = dict(confirm=[], ignore=[])
    for root in roots:
        own = config.load(root).get("architecture") or {}
        for k in rules:
            rules[k] += [x for x in own.get(k, []) if isinstance(x, (str, dict))]
    out.resolve()
    out.correct(rules)
    finish_schema(out)
    finish_messaging(out)
    if catalog:
        import_catalog(out, catalog, {x.name for x in roots})
    out.hide(rules)
    return out.result()


def before(g):
    """The code map as it was at the base commit: removed units back, added ones out."""
    nodes = [dict(n, change=None) for n in g["nodes"] if n.get("change") != "added"]
    edges = [e for e in g["edges"] if e.get("change") != "added"]
    return {"nodes": nodes, "edges": edges}


def attach(g, roots, head, locks, catalog=None, base=None):
    try:
        from .analyzers import contracts, manifests, schema  # noqa: F401
    except ImportError as e:
        raise RuntimeError("--architecture needs three more packages: pip install 'sqlglot>=27,<30' 'graphql-core>=3.2,<3.3' 'python-hcl2>=7,<8' "
                           "(in a Keel checkout: pip install -e '.[architecture]')") from e
    g["architecture"] = build(g, roots, head, locks, catalog)
    from . import lineage
    lineage.summarize(g["architecture"])
    g["architecture"]["journeys"] = journeys.summarize(g)
    if base:
        from . import changes, decisions
        previous = before(g)
        # Removed edges belong to the base map.
        previous["edges"] = [dict(e, change=None) for e in previous["edges"]]
        previous["architecture"] = build(previous, roots, base)
        g["architecture"]["changes"] = changes.compare(previous["architecture"], g["architecture"], g, roots, head, base)
        g["architecture"]["review"] = decisions.review(g, previous)
        changes.risk(g)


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
