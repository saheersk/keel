"""Static PostgreSQL relationships. Keep identifiers and types, never query text or defaults."""

import ast

import sqlglot
from sqlglot import exp


def table(t):
    return ".".join(part.name if part.args.get("quoted") else part.name.lower() for part in t.parts)


def line(node):
    ident = node.find(exp.Identifier)
    return ident.meta.get("line", 1) if ident else 1


def names(items):
    return tuple(x.name for x in items)


def ddl(out, stmt):
    owner = stmt.this if isinstance(stmt.this, exp.Table) else stmt.this.this
    if not isinstance(owner, exp.Table):
        return
    name = table(owner)
    src = out.node("Table", name, line(owner))
    for action in stmt.args.get("actions") or []:
        if isinstance(action, exp.Drop) and str(action.args.get("kind")).upper() == "COLUMN":
            out.drop_field(src, action.this.name)
            out.migration("Drop column", src, action.this.name, line(action))
        elif isinstance(action, exp.RenameColumn):
            out.rename_field(src, action.this.name, action.args["to"].name)
            out.migration("Rename column", src, action.this.name, line(action))
        elif isinstance(action, exp.AlterRename) and isinstance(action.this, exp.Table):
            out.rename_table(src, table(action.this), line(action))
            return
        elif isinstance(action, exp.AlterColumn):
            if action.args.get("dtype"):
                out.retype_field(src, action.this.name, action.args["dtype"].sql(dialect="postgres"))
                out.migration("Column type change", src, action.this.name, line(action))
            if action.args.get("allow_null") is False:
                out.migration("Set NOT NULL", src, action.this.name, line(action))
        elif isinstance(action, exp.ColumnDef):
            flags = [type(c.args.get("kind")) for c in action.constraints]
            if exp.NotNullColumnConstraint in flags and exp.DefaultColumnConstraint not in flags and exp.PrimaryKeyColumnConstraint not in flags:
                out.migration("NOT NULL without default", src, action.name, line(action))
    for col in stmt.find_all(exp.ColumnDef):
        kind = col.args.get("kind")
        flags = [type(c.args.get("kind")) for c in col.constraints]
        suffix = ""
        if exp.PrimaryKeyColumnConstraint in flags:
            suffix = " · PK"
            out.key(src, (col.name,), "primary key")
        elif exp.UniqueColumnConstraint in flags:
            suffix = " · unique"
            out.key(src, (col.name,), "unique")
        out.field(src, col.name, (kind.sql(dialect="postgres") if kind else "column") + suffix)
    for pk in stmt.find_all(exp.PrimaryKey):
        for col in pk.expressions:
            out.field(src, col.name, "PK")
        out.key(src, names(pk.expressions), "primary key")
    for unique in stmt.find_all(exp.UniqueColumnConstraint):
        if isinstance(unique.this, exp.Schema):
            out.key(src, names(unique.this.expressions), "unique")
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
        dst = out.node("Table", table(target), line(ref), declared=False)
        out.foreign_key(out.link(src, dst, "Foreign key", detail, line(ref)), src, cols)


def index(out, stmt):
    idx = stmt.this
    target = idx.args.get("table") if isinstance(idx, exp.Index) else None
    params = idx.args.get("params") if target else None
    if not isinstance(target, exp.Table) or not params:
        return
    # Expression indexes such as lower(email) do not cover a plain column.
    cols = tuple(c.this.name for c in params.args.get("columns") or [] if isinstance(c, exp.Ordered) and isinstance(c.this, exp.Column))
    if cols:
        src = out.node("Table", table(target), line(target), declared=False)
        out.key(src, cols, "unique index" if stmt.args.get("unique") else "index", idx.name)
        if not stmt.args.get("concurrently"):
            out.migration("Index without CONCURRENTLY", src, ", ".join(cols), line(target))


def drop(out, stmt):
    kind = str(stmt.args.get("kind")).upper()
    if kind == "TABLE" and isinstance(stmt.this, exp.Table):
        out.drop_table(table(stmt.this), line(stmt.this))
    elif kind == "INDEX" and isinstance(stmt.this, exp.Table):
        out.drop_index(stmt.this.name)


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
    transaction = None
    for stmt in sqlglot.parse(text, read="postgres"):
        if isinstance(stmt, exp.Transaction):
            transaction = dict(file=out.file, repo=out.repo, outcome="Open", steps=[])
            out.transactions.append(transaction)
        elif isinstance(stmt, (exp.Commit, exp.Rollback)) and transaction:
            transaction["outcome"] = type(stmt).__name__
            transaction = None
        elif transaction and stmt:
            action = type(stmt).__name__
            if isinstance(stmt, exp.Select) and stmt.args.get("locks"):
                action = "Lock"
            for target in stmt.find_all(exp.Table):
                transaction["steps"].append(dict(action=action, table=table(target), line=line(target)))
        kind = str(stmt.args.get("kind")).upper() if stmt else ""
        if isinstance(stmt, (exp.Create, exp.Alter)) and kind == "TABLE":
            ddl(out, stmt)
        elif isinstance(stmt, exp.Create) and kind == "INDEX":
            index(out, stmt)
        elif isinstance(stmt, exp.Drop):
            drop(out, stmt)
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
        model = "sqlmodel" in text and any(k.arg == "table" and isinstance(k.value, ast.Constant) and k.value.value is True for k in cls.keywords)
        if model and not name and not any(isinstance(key, ast.Name) and key.id == "__tablename__" for key, _ in assigns):
            name = cls.name.lower()
        if not name:
            continue
        src = out.node("Table", name, cls.lineno)
        for key, call in assigns:
            if not isinstance(key, ast.Name) or not isinstance(call, ast.Call):
                continue
            if isinstance(call.func, ast.Name) and call.func.id in factories:
                call = factories[call.func.id]
            is_field = model and ast.unparse(call.func).split(".")[-1] == "Field"
            if not is_field and ast.unparse(call.func).split(".")[-1] not in {"Column", "mapped_column"}:
                continue
            flag = {k.arg for k in call.keywords if isinstance(k.value, ast.Constant) and k.value.value is True}
            pk = "primary_key" in flag
            col = call.args[0].value if not is_field and call.args and isinstance(call.args[0], ast.Constant) and isinstance(call.args[0].value, str) else key.id
            if pk or "unique" in flag or "index" in flag:
                out.key(src, (col,), "primary key" if pk else "unique" if "unique" in flag else "index")
            if is_field:
                for kw in call.keywords:
                    if kw.arg == "foreign_key" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str) and "." in kw.value.value:
                        remote, field = kw.value.value.rsplit(".", 1)
                        target = out.node("Table", remote, kw.lineno, declared=False)
                        out.foreign_key(out.link(src, target, "Foreign key", col + " → " + field, kw.lineno, "ORM"), src, [col])
            kind = "ORM"
            for arg in call.args:
                token = arg.func if isinstance(arg, ast.Call) else arg
                if isinstance(token, (ast.Name, ast.Attribute)):
                    label = ast.unparse(token).split(".")[-1]
                    if label not in {"ForeignKey", "CheckConstraint"}:
                        kind = label
                        break
            out.field(src, col, kind + (" · PK" if pk else " · unique" if "unique" in flag else ""))
            for arg in call.args:
                if isinstance(arg, ast.Call) and ast.unparse(arg.func).split(".")[-1] == "ForeignKey" and arg.args:
                    ref = arg.args[0]
                    if isinstance(ref, ast.Constant) and isinstance(ref.value, str) and "." in ref.value:
                        remote, field = ref.value.rsplit(".", 1)
                        edge = out.link(src, out.node("Table", remote, arg.lineno, declared=False), "Foreign key", col + " → " + field, arg.lineno, "ORM")
                        out.foreign_key(edge, src, [col])
        for key, value in assigns:
            if isinstance(key, ast.Name) and key.id == "__table_args__" and isinstance(value, (ast.Tuple, ast.List)):
                for item in value.elts:
                    kind = ast.unparse(item.func).split(".")[-1] if isinstance(item, ast.Call) else ""
                    cols = tuple(a.value for a in item.args if isinstance(a, ast.Constant) and isinstance(a.value, str)) if kind else ()
                    if kind == "Index":
                        unique = any(k.arg == "unique" and isinstance(k.value, ast.Constant) and k.value.value is True for k in item.keywords)
                        out.key(src, cols[1:], "unique index" if unique else "index", cols[0] if cols else "")
                    elif kind in {"UniqueConstraint", "PrimaryKeyConstraint"}:
                        out.key(src, cols, "unique" if kind == "UniqueConstraint" else "primary key")


def alembic(out, text):
    """Indexes, unique constraints and new NOT NULL columns in Alembic revisions. Revision order is not known, so drops are not applied."""
    for call in ast.walk(ast.parse(text)):
        if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute) or call.func.attr not in {"create_index", "create_unique_constraint"}:
            continue
        args = call.args[:3]
        # Autogenerated revisions name the index with op.f("ix_..."); only the table and columns must be literal.
        if len(args) < 3 or not isinstance(args[1], ast.Constant) or not isinstance(args[2], (ast.List, ast.Tuple)):
            continue
        cols = tuple(e.value for e in args[2].elts if isinstance(e, ast.Constant) and isinstance(e.value, str))
        unique = call.func.attr == "create_unique_constraint" or any(k.arg == "unique" and isinstance(k.value, ast.Constant) and k.value.value is True for k in call.keywords)
        if cols and isinstance(args[1].value, str):
            src = out.node("Table", args[1].value, call.lineno, declared=False)
            label = args[0].value if isinstance(args[0], ast.Constant) else ast.unparse(args[0])
            out.key(src, cols, "unique index" if unique else "index", str(label))
            if call.func.attr == "create_index" and not any(k.arg == "postgresql_concurrently" and isinstance(k.value, ast.Constant) and k.value.value for k in call.keywords):
                out.migration("Index without CONCURRENTLY", src, ", ".join(cols), call.lineno)
    for call in ast.walk(ast.parse(text)):
        # op.add_column("t", sa.Column("c", sa.Integer(), nullable=False)) with no server_default fails on a table with rows
        if isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute) and call.func.attr == "add_column" and len(call.args) >= 2:
            name, column = call.args[:2]
            if not (isinstance(name, ast.Constant) and isinstance(name.value, str) and isinstance(column, ast.Call) and column.args):
                continue
            kw = {k.arg: k.value for k in column.keywords}
            label = column.args[0]
            if isinstance(label, ast.Constant) and isinstance(label.value, str) and isinstance(kw.get("nullable"), ast.Constant) and kw["nullable"].value is False and "server_default" not in kw:
                out.migration("NOT NULL without default", out.node("Table", name.value, call.lineno, declared=False), label.value, call.lineno)
