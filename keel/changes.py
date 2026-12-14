"""What a change does to contracts, schema and messaging: the architecture maps of two commits, compared.

Each check is a candidate with its evidence. `breaking`: clients or running code can fail after the deploy.
`risky`: the deploy itself can lock or lose data. Consumers are the ones visible in the mapped repositories.
"""

from __future__ import annotations

import re
from collections import defaultdict
from pathlib import Path

from . import git
from .graph import adjacency, reach

CONTRACTS = {"OpenAPI", "GraphQL", "GraphQL type", "GraphQL input", "gRPC", "gRPC message", "tRPC"}
CHANNELS = {"Kafka", "Rabbit queue", "Rabbit exchange"}
COMPARED = CONTRACTS | CHANNELS | {"Table"}
LINKS = {"Foreign key", "Publishes", "Publishes changes", "Consumed by", "Captures changes", "Binds queue", "Dead-letters to", "Retries through", "Calls", "Route match"}
FEEDS = {"Publishes", "Publishes changes", "Binds queue", "Dead-letters to", "Retries through"}
MARKERS = {"indexed", "only in database", "not in database"}
REMOVED = {"OpenAPI": "API operation removed", "GraphQL": "GraphQL field removed", "GraphQL type": "GraphQL type removed", "GraphQL input": "GraphQL input type removed",
           "gRPC": "gRPC method removed", "gRPC message": "Protobuf message removed", "tRPC": "tRPC procedure removed"}
OUTSIDE = {
    "api": "Clients outside the mapped repositories are not visible here.",
    "messaging": "Services outside the mapped repositories may also read or write this channel.",
    "schema": "Code outside the mapped repositories, reports and scripts may also use it.",
}
INPUTS = ("query ", "path ", "header ", "cookie ", "body ", "arg ")


def ident(x):
    return x["repo"], x["kind"], x["name"]


def live(x):
    return x["declared"] and not x.get("dropped") if x["kind"] == "Table" else True


def clean(value):
    return " · ".join(p for p in value.split(" · ") if p not in MARKERS)


def kind_of(value):
    return value.split(" · ")[0]


def required(value):
    return "required" in value.split(" · ")


def index(data):
    items = {}
    for x in data["resources"]:
        if x["kind"] in COMPARED and live(x):
            items.setdefault(ident(x), x)
    return items


def compare(old, new, g, roots, head, base):
    """Resources and relationships added, removed or changed, and the checks that make a change breaking or risky."""
    before, after = index(old), index(new)
    names = {x["id"]: x for x in new["resources"]}
    out = Checks(new, g, roots, head)
    resources = []
    for key in sorted(before.keys() | after.keys(), key=lambda k: (k[1], k[0] or "", k[2])):
        a, b = before.get(key), after.get(key)
        if a and b:
            fa, fb = ({k: clean(v) for k, v in x["fields"].items()} for x in (a, b))
            delta = dict(added={k: fb[k] for k in fb.keys() - fa.keys()}, removed={k: fa[k] for k in fa.keys() - fb.keys()},
                         changed={k: [fa[k], fb[k]] for k in fa.keys() & fb.keys() if fa[k] != fb[k]})
            if any(delta.values()):
                resources.append(dict(entry(b), change="changed", fields=delta))
                out.fields(a, b, delta)
        else:
            x = a or b
            resources.append(dict(entry(x), change="removed" if a else "added", fields=dict(added={}, removed={}, changed={})))
            if a:
                out.removed(a, before, after)
    out.messaging(old, new)
    out.migrations(old, new, before)
    links = []
    keys = [{}, {}]
    for side, data in enumerate((old, new)):
        items = {x["id"]: x for x in data["resources"]}
        for e in data["links"]:
            if e["kind"] in LINKS:
                keys[side].setdefault((ident(items[e["source"]]), ident(items[e["target"]]), e["kind"], e["detail"]), (e, items))
    for side, change in ((0, "removed"), (1, "added")):
        for k in keys[side].keys() - keys[1 - side].keys():
            e, items = keys[side][k]
            if items[e["source"]]["kind"] in {"Source"} and items[e["target"]]["kind"].endswith("reference"):
                continue
            links.append(dict(source=items[e["source"]]["name"], target=items[e["target"]]["name"], kind=e["kind"], detail=e["detail"], change=change,
                              file=e["file"], line=e["line"], ids=[x for x in (e["source"], e["target"]) if x in names] if change == "added" else []))
    links.sort(key=lambda x: (x["kind"], x["source"], x["target"]))
    checks = sorted(out.found.values(), key=lambda c: (c["level"] != "breaking", c["area"], c["id"]))
    counts = {k: sum(r["change"] == k for r in resources) for k in ("added", "removed", "changed")}
    counts.update(breaking=sum(c["level"] == "breaking" for c in checks), risky=sum(c["level"] == "risky" for c in checks))
    return dict(base=base, head=head or "working tree", resources=resources, links=links[:500], checks=checks, counts=counts)


def entry(x):
    return dict(id=x["id"], kind=x["kind"], name=x["name"], repo=x["repo"], file=x["file"], line=x["line"])


class Checks:
    def __init__(self, new, g, roots, head):
        self.found = {}
        self.new = new
        self.items = {x["id"]: x for x in new["resources"]}
        self.g = g
        self.nodes = {n["id"]: n for n in g["nodes"] if n.get("change") != "removed"}
        self.edges = [e for e in g["edges"] if e.get("change") != "removed" and e["source"] in self.nodes and e["target"] in self.nodes]
        self.up = adjacency(self.edges)[1]
        self.roots, self.head = roots, head
        self.texts = {}

    def add(self, level, area, rule, x, title, detail, part="", consumers=(), file=None, line=None):
        ident = ":".join(filter(None, [rule, x["repo"] or "-", x["name"], part]))
        if file is None and not x["line"] and consumers:  # a channel has no declaration: point at its first user
            file, line = consumers[0].get("file"), consumers[0].get("line")
        units = [c for c in consumers if c.get("unit")]
        tests = sorted({self.nodes[t]["name"] for t in reach([c["unit"] for c in units], self.up) if self.nodes.get(t, {}).get("kind") == "test"})
        self.found.setdefault(ident, dict(
            id=ident, level=level, area=area, rule=rule, title=title, detail=detail, kind=x["kind"], name=x["name"], repo=x["repo"],
            resource=x["id"] if x["id"] in self.items else None, file=x["file"] if file is None else file, line=x["line"] if line is None else line,
            consumers=list(consumers)[:20], tests=tests[:20], outside=OUTSIDE[area]))

    # Who uses a resource in the head commit
    def unit(self, n, evidence):
        return dict(name=n["name"], file=n.get("file"), line=n.get("line"), repo=n.get("repo"), unit=n["id"], evidence=evidence)

    def callers(self, x):
        """Clients of an API operation: HTTP calls in the code map, GraphQL and tRPC operations in source."""
        found = {}
        if x["kind"] == "OpenAPI":
            for e in self.edges:
                t = self.nodes[e["target"]]
                if e["kind"] == "http" and t["kind"] in {"endpoint", "missing_endpoint"} and t["name"] == x["name"] and t.get("repo") in (None, x["repo"]):
                    found.setdefault(e["source"], self.unit(self.nodes[e["source"]], "HTTP call in the code map"))
            for n in self.nodes.values():  # tests that call the route directly
                if n["kind"] == "endpoint" and n["name"] == x["name"]:
                    for t in self.up.get(n["id"], ()):
                        if self.nodes[t]["kind"] == "test":
                            found.setdefault(t, self.unit(self.nodes[t], "Test calls the route"))
        elif x["kind"] in {"GraphQL", "tRPC"}:
            for e in self.new["links"]:
                t = self.items[e["target"]]
                if e["kind"] == "Calls" and t["name"] == x["name"] and t["kind"] in {x["kind"], x["kind"] + " reference"}:
                    s = self.items[e["source"]]
                    n = self.nodes.get(s.get("unit"))
                    found.setdefault(s["id"], self.unit(n, "Operation in source") if n else dict(name=s["name"], file=e["file"], line=e["line"], repo=s["repo"], evidence="Operation in source"))
        return list(found.values())

    def table_units(self, x):
        name = x["name"].lower().removeprefix("public.")
        units = {}
        for e in self.edges:
            if e["kind"] in {"reads", "writes"} and e["target"].startswith("table:") and e["target"][6:].lower().removeprefix("public.") == name:
                n = self.nodes[e["source"]]
                if not x["repo"] or len(self.roots) == 1 or n.get("repo") in (None, x["repo"]):
                    units[n["id"]] = n
        return list(units.values())

    def read(self, file):
        if file not in self.texts:
            by = {r.name: r for r in self.roots}
            root, rel = (by.get(file.split("/", 1)[0]), file.split("/", 1)[-1]) if len(self.roots) > 1 else (self.roots[0], file)
            text = ""
            if root and self.head:
                refs = dict(p.split("=", 1) for p in self.head.split(",")) if "=" in self.head else {}
                text = git.run(root, "show", f"{refs.get(root.name, self.head)}:{rel}")
            elif root and (Path(root) / rel).is_file():
                text = (Path(root) / rel).read_text(errors="ignore")
            self.texts[file] = text.splitlines()
        return self.texts[file]

    def column_users(self, x, column):
        """Code that reads or writes the table and still names the column."""
        word = re.compile(r"(?<![\w$])" + re.escape(column) + r"(?![\w$])")
        users = []
        for n in self.table_units(x):
            if not n.get("file") or not n.get("line"):
                continue
            rows = self.read(n["file"])[n["line"] - 1: n.get("endLine") or n["line"]]
            hit = next((i for i, row in enumerate(rows) if word.search(row)), None)
            if hit is not None:
                users.append(dict(self.unit(n, "Names the column"), line=n["line"] + hit))
        return users

    # Rules
    def removed(self, x, before, after):
        if x["kind"] in CONTRACTS:
            what = {"OpenAPI": "operation", "GraphQL": "field", "tRPC": "procedure", "gRPC": "method"}.get(x["kind"], "type")
            self.add("breaking", "api", "removed", x, REMOVED[x["kind"]], f"{x['name']} is no longer in the contract. Clients that still use this {what} get an error.", consumers=self.callers(x))
        elif x["kind"] == "Table":
            users = [self.unit(n, "Reads or writes the table") for n in self.table_units(x)]
            at = (self.items.get(x["id"]) or {}).get("dropped", "").split(" · ")[0]
            file, _, line = at.rpartition(":") if at else (x["file"], "", x["line"])
            line = int(line) if str(line).isdigit() else None
            if users:
                self.add("breaking", "schema", "table-dropped", x, "Table dropped while code still uses it", f"{x['name']} is dropped or renamed, and code in this commit still reads or writes it.",
                         consumers=users, file=file, line=line)
            else:
                self.add("risky", "schema", "table-dropped", x, "Table dropped", f"{x['name']} is dropped or renamed. Its data is lost unless it was copied first.", file=file, line=line)

    def fields(self, a, b, delta):
        k = b["kind"]
        if k == "Table":
            renamed = {r["old"]: r["new"] for r in self.new.get("renamed", []) if r["table"] == b["id"]}
            where = {m["column"]: (m["file"], m["line"]) for m in self.new.get("migrations", []) if m["table"] == b["id"] and m["kind"] in {"Drop column", "Rename column"}}
            for col in delta["removed"]:
                users = self.column_users(b, col)
                to = renamed.get(col)
                file, line = where.get(col, (b["file"], b["line"]))
                if users:
                    self.add("breaking", "schema", "column-renamed" if to else "column-dropped", b, f"Column {'renamed' if to else 'dropped'} while code still uses it",
                             f"{b['name']}.{col}" + (f" is now {to}" if to else " is dropped") + ", and code that reads or writes the table still names it.", col, users, file, line)
                elif not to:
                    self.add("risky", "schema", "column-dropped", b, "Column dropped", f"{b['name']}.{col} is dropped. Its data is lost unless it was copied first.", col, file=file, line=line)
            return
        if k in {"OpenAPI", "GraphQL", "GraphQL input"}:
            consumers = self.callers(b)
            for name, value in delta["added"].items():
                if (k == "GraphQL input" or name.startswith(INPUTS)) and required(value):
                    self.add("breaking", "api", "new-required-input", b, "New required input", f"{label(b, name)} is required. Clients that do not send it get an error.", name, consumers)
            for name, (was, now) in delta["changed"].items():
                is_input = k == "GraphQL input" or name.startswith(INPUTS)
                if is_input and required(now) and not required(was):
                    self.add("breaking", "api", "now-required", b, "Input is now required", f"{label(b, name)} was optional and is now required.", name, consumers)
                elif kind_of(was) != kind_of(now) and not (kind_of(was).rstrip("!") == kind_of(now) if is_input else kind_of(now) == kind_of(was) + "!"):
                    self.add("breaking", "api", "type-changed", b, "Type changed", f"{label(b, name)} changed from {kind_of(was)} to {kind_of(now)}.", name, consumers)
            for name in delta["removed"]:
                if name.startswith(("response ", "arg ")) or k == "GraphQL input":
                    self.add("breaking", "api", "field-removed", b, "Argument removed" if name.startswith("arg ") else "Field removed",
                             f"{label(b, name)} is gone. Clients that " + ("send" if name.startswith("arg ") or k == "GraphQL input" else "read") + " it break.", name, consumers)
        elif k == "GraphQL type":
            for name in delta["removed"]:
                self.add("breaking", "api", "field-removed", b, "Field removed", f"{b['name']}.{name} is gone. Queries that select it fail validation.", name)
            for name, (was, now) in delta["changed"].items():
                if now != was + "!":
                    self.add("breaking", "api", "type-changed", b, "Type changed", f"{b['name']}.{name} changed from {was} to {now}.", name)
        elif k == "gRPC message":
            reserved = {x.strip() for x in b["fields"].get("reserved", "").replace('"', "").split(",")}
            for name, value in delta["removed"].items():
                if name == "reserved":
                    continue
                number = value.rsplit("= ", 1)[-1]
                if name not in reserved and number not in reserved and not any(within(number, r) for r in reserved):
                    self.add("breaking", "api", "field-removed", b, "Protobuf field removed without reserving it",
                             f"{b['name']}.{name} = {number} is gone and its number is not reserved. A later field can reuse the number and old clients misread it.", name)
            for name, (was, now) in delta["changed"].items():
                if name == "reserved":
                    continue
                if was.rsplit("= ", 1)[-1] != now.rsplit("= ", 1)[-1]:
                    self.add("breaking", "api", "number-changed", b, "Protobuf field number changed", f"{b['name']}.{name} moved from {was.rsplit('= ', 1)[-1]} to {now.rsplit('= ', 1)[-1]}. Old and new clients stop agreeing on the wire.", name)
                elif was != now:
                    self.add("breaking", "api", "type-changed", b, "Protobuf field type changed",
                             f"{b['name']}.{name} changed from {was.rsplit(' = ', 1)[0]} to {now.rsplit(' = ', 1)[0]}.", name)
        elif k == "gRPC":
            for name, (was, now) in delta["changed"].items():
                self.add("breaking", "api", "type-changed", b, f"{name} message changed", f"{b['name']} now takes {now} instead of {was}." if name == "Request" else f"{b['name']} now returns {now} instead of {was}.", name)

    def messaging(self, old, new):
        def sides(data):
            items = {x["id"]: x for x in data["resources"]}
            feed, read = defaultdict(dict), defaultdict(dict)
            for e in data["links"]:
                s, t = items[e["source"]], items[e["target"]]
                if e["kind"] in FEEDS and t["kind"] in CHANNELS and not t["repo"]:
                    feed[t["kind"], t["name"]][s["id"]] = (s, e)
                if e["kind"] == "Consumed by" and s["kind"] in CHANNELS and not s["repo"]:
                    read[s["kind"], s["name"]][t["id"]] = (t, e)
            return feed, read

        (f0, r0), (f1, r1) = sides(old), sides(new)
        channels = {(x["kind"], x["name"]): x for x in new["resources"] if x["kind"] in CHANNELS and not x["repo"]}
        old_channels = {(x["kind"], x["name"]): x for x in old["resources"] if x["kind"] in CHANNELS and not x["repo"]}
        for key in f0.keys() & r0.keys():
            x = channels.get(key) or old_channels[key]
            fed, read = f1.get(key, {}), r1.get(key, {})
            if read and not fed:
                gone = set(f0[key]) - set(fed)
                moved = sorted({k[1] for k, v in f1.items() if k not in f0 and k[0] == key[0] and gone & set(v)})
                self.add("breaking", "messaging", "no-publisher", x, "Consumers remain, but nothing publishes",
                         f"{key[1]} lost its publishers in this change" + (f"; they now write to {', '.join(moved)}" if moved else "") + ". Its consumers stop receiving messages.",
                         consumers=[self.channel_user(s, e) for s, e in read.values()])
            elif fed and not read:
                gone = set(r0[key]) - set(read)
                moved = sorted({k[1] for k, v in r1.items() if k not in r0 and k[0] == key[0] and gone & set(v)})
                self.add("breaking", "messaging", "no-consumer", x, "Still published, but no longer read",
                         f"{key[1]} lost its consumers in this change" + (f"; they now read {', '.join(moved)}" if moved else "") + ". Messages pile up unread.",
                         consumers=[self.channel_user(s, e) for s, e in fed.values()])

    def channel_user(self, x, e):
        n = self.nodes.get(x.get("unit"))
        return self.unit(n, e["kind"]) if n else dict(name=x["name"], file=e["file"], line=e["line"], repo=x["repo"], evidence=e["kind"])

    def migrations(self, old, new, before):
        seen = {(m["kind"], m["table"], m["column"], m["file"]) for m in old.get("migrations", [])}
        risk = {
            "Index without CONCURRENTLY": ("risky", "Index built without CONCURRENTLY", "blocks writes to {table} while the index on {column} builds. Use CREATE INDEX CONCURRENTLY outside a transaction."),
            "NOT NULL without default": ("breaking", "NOT NULL column with no default", "{table}.{column} is added as NOT NULL with no default. The migration fails if the table has rows; add a default or backfill first."),
            "Set NOT NULL": ("risky", "SET NOT NULL scans the table", "{table}.{column} becomes NOT NULL: PostgreSQL checks every row under an exclusive lock. Add a NOT VALID check constraint and validate it first."),
            "Column type change": ("risky", "Column type change", "{table}.{column} changes type. PostgreSQL may rewrite the table under an exclusive lock, and existing values can fail to convert."),
        }
        old_tables = {x["id"] for x in before.values() if x["kind"] == "Table"}
        for m in new.get("migrations", []):
            if (m["kind"], m["table"], m["column"], m["file"]) in seen or m["table"] not in old_tables:
                continue  # an old statement, or a table this change creates
            if m["kind"] not in risk:
                continue
            level, title, text = risk[m["kind"]]
            x = self.items[m["table"]]
            self.add(level, "schema", m["kind"].lower().replace(" ", "-"), x, title, text.format(table=x["name"], column=m["column"]), m["column"], file=m["file"], line=m["line"])


def label(x, name):
    where, _, field = name.partition(" ")
    if x["kind"] == "GraphQL input":
        return f"{x['name']}.{name}"
    if where == "arg":
        return f"Argument {field} of {x['name']}"
    return f"{where.capitalize()} field {field} of {x['name']}" if where in {"body", "response"} else f"{where.capitalize()} parameter {field} of {x['name']}"


def within(number, spec):
    m = re.fullmatch(r"(\d+)\s+to\s+(\d+|max)", spec)
    return bool(m) and number.isdigit() and int(m[1]) <= int(number) <= (int(m[2]) if m[2].isdigit() else 536870911)


def gate(g, level):
    """Contract checks that should fail the build."""
    checks = (g.get("architecture") or {}).get("changes", {}).get("checks", [])
    return [c for c in checks if c["level"] == "breaking" or level == "risky"]


def risk(g):
    """Fold contract checks into the PR map's one-word risk."""
    im = (g.get("diff") or {}).get("impact")
    changes = (g.get("architecture") or {}).get("changes")
    if not im or not changes:
        return
    r = im["risk"]
    n, m = changes["counts"]["breaking"], changes["counts"]["risky"]
    if n:
        r["why"].insert(0, f"{n} breaking contract or schema change{'s' if n > 1 else ''}")
        r["level"] = "high"
    if m:
        r["why"].insert(1 if n else 0, f"{m} risky migration or schema change{'s' if m > 1 else ''}")
        if r["level"] == "low":
            r["level"] = "medium"
    r["counts"]["contracts"] = n + m
