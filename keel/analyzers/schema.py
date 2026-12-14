"""Static PostgreSQL relationships. Keep identifiers and types, never query text or defaults."""

import ast

import sqlglot
from sqlglot import exp


def table(t):
    return ".".join(part.name if part.args.get("quoted") else part.name.lower() for part in t.parts)


def line(node):
    ident = node.find(exp.Identifier)
    return ident.meta.get("line", 1) if ident else 1


def ddl(out, stmt):
    owner = stmt.this if isinstance(stmt.this, exp.Table) else stmt.this.this
    if not isinstance(owner, exp.Table):
        return
    name = table(owner)
    src = out.node("Table", name, line(owner))
    for col in stmt.find_all(exp.ColumnDef):
        kind = col.args.get("kind")
        flags = [type(c.args.get("kind")) for c in col.constraints]
        suffix = " · PK" if exp.PrimaryKeyColumnConstraint in flags else ""
        out.field(src, col.name, (kind.sql(dialect="postgres") if kind else "column") + suffix)
    for pk in stmt.find_all(exp.PrimaryKey):
        for col in pk.expressions:
            out.field(src, col.name, "PK")
    for ref in stmt.find_all(exp.Reference):
        target = ref.find(exp.Table)
        if not target:
            continue
        key = ref.find_ancestor(exp.ForeignKey, exp.ColumnDef)
        if not key:
            continue
        cols = [key.name] if isinstance(key, exp.ColumnDef) else [x.name for x in key.expressions]
        remote = [x.name for x in ref.this.expressions]
        detail = ", ".join(cols) + " → " + (", ".join(remote) or "primary key")
        out.link(src, out.node("Table", table(target), line(ref), declared=False), "Foreign key", detail, line(ref))


def query(out, stmt):
    for sel in stmt.find_all(exp.Select):
        names = {t.alias_or_name: table(t) for t in sel.find_all(exp.Table) if t.find_ancestor(exp.Select) is sel and not t.find_ancestor(exp.Lock)}
        for join in sel.args.get("joins", []):
            condition = join.args.get("on")
            if not condition:
                continue
            for expr in condition.find_all(exp.EQ):
                a, b = expr.left, expr.right
                if not all(isinstance(c, exp.Column) and c.table in names for c in (a, b)):
                    continue
                if expr.find_ancestor(exp.Select) is not sel:
                    continue
                left, right = [out.node("Table", names[c.table], line(c), declared=False) for c in (a, b)]
                out.link(left, right, "Query join", a.name + " = " + b.name, line(expr), "Static SQL")
        for lock in sel.args.get("locks", []):
            mode = ("NO KEY UPDATE" if lock.args.get("key") else "UPDATE") if lock.args["update"] else ("KEY SHARE" if lock.args.get("key") else "SHARE")
            targets = [x.name for x in lock.expressions] or list(names)
            for alias in targets:
                if alias in names:
                    out.link(out.source(line(sel)), out.node("Table", names[alias], line(sel), declared=False), "Lock request", "FOR " + mode, line(sel), "Static SQL")


def sql(out, text):
    # pg_dump uses psql meta commands. They are never run.
    text = "\n".join("" if row.startswith("\\") or row.startswith("SET ") else row for row in text.splitlines())
    for stmt in sqlglot.parse(text, read="postgres"):
        if isinstance(stmt, (exp.Create, exp.Alter)) and str(stmt.args.get("kind")).upper() == "TABLE":
            ddl(out, stmt)
        if stmt:
            query(out, stmt)


def sqlalchemy(out, text):
    tree = ast.parse(text)
    factories = {}
    for fn in tree.body:
        if isinstance(fn, ast.FunctionDef):
            calls = [s.value for s in fn.body if isinstance(s, ast.Return) and isinstance(s.value, ast.Call)]
            if len(calls) == 1 and ast.unparse(calls[0].func).split(".")[-1] in {"Column", "mapped_column"}:
                factories[fn.name] = calls[0]
    for cls in ast.walk(tree):
        if not isinstance(cls, ast.ClassDef):
            continue
        assigns = [(s.targets[0] if isinstance(s, ast.Assign) else s.target, s.value) for s in cls.body if isinstance(s, (ast.Assign, ast.AnnAssign))]
        name = next((v.value for k, v in assigns if isinstance(k, ast.Name) and k.id == "__tablename__" and isinstance(v, ast.Constant) and isinstance(v.value, str)), None)
        if not name:
            continue
        src = out.node("Table", name, cls.lineno)
        for key, call in assigns:
            if not isinstance(key, ast.Name) or not isinstance(call, ast.Call):
                continue
            if isinstance(call.func, ast.Name) and call.func.id in factories:
                call = factories[call.func.id]
            if ast.unparse(call.func).split(".")[-1] not in {"Column", "mapped_column"}:
                continue
            pk = any(k.arg == "primary_key" and isinstance(k.value, ast.Constant) and k.value.value is True for k in call.keywords)
            col = call.args[0].value if call.args and isinstance(call.args[0], ast.Constant) and isinstance(call.args[0].value, str) else key.id
            kind = "ORM"
            for arg in call.args:
                token = arg.func if isinstance(arg, ast.Call) else arg
                if isinstance(token, (ast.Name, ast.Attribute)):
                    label = ast.unparse(token).split(".")[-1]
                    if label not in {"ForeignKey", "CheckConstraint"}:
                        kind = label
                        break
            out.field(src, col, kind + (" · PK" if pk else ""))
            for arg in call.args:
                if isinstance(arg, ast.Call) and ast.unparse(arg.func).split(".")[-1] == "ForeignKey" and arg.args:
                    ref = arg.args[0]
                    if isinstance(ref, ast.Constant) and isinstance(ref.value, str) and "." in ref.value:
                        remote, field = ref.value.rsplit(".", 1)
                        out.link(src, out.node("Table", remote, arg.lineno, declared=False), "Foreign key", col + " → " + field, arg.lineno, "ORM")
