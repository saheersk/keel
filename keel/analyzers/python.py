"""Python analyzer: functions, calls, FastAPI routes, SQLAlchemy tables, job queues, external services.

Works on the source text with the stdlib `ast` module only: nothing in the target project is imported or run.
"""

from __future__ import annotations

import ast
import collections
import hashlib
import re
import warnings
from dataclasses import dataclass, field
from pathlib import Path

from .. import progress
from .workspace import walk as source_walk

SKIP_DIRS = {"node_modules", ".venv", "venv", "__pycache__", ".git", "migrations", "tests", "test", "legacy", "dist", "build", ".tox", "site-packages", "fixtures", "__fixtures__", "__mocks__", "testdata", "codefixes", "snippets", "samples"}
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options"}
WRITE_CALLS = {"insert", "update", "delete", "add", "add_all", "merge"}
EXTERNAL_MODULES = {
    "boto3": "AWS S3",
    "botocore": "AWS S3",
    "smtplib": "SMTP email",
    "sendgrid": "Email (SendGrid)",
    "resend": "Email (Resend)",
    "googleapiclient": "Google / YouTube API",
    "google_auth_oauthlib": "Google OAuth",
    "google": "Google / YouTube API",
    "stripe": "Stripe",
    "razorpay": "Razorpay",
    "openai": "OpenAI",
    "anthropic": "Anthropic",
    "redis": "Redis",
    "httpx": "HTTP",
    "requests": "HTTP",
}
# method names too generic to guess the class from
COMMON_METHODS = {
    "get",
    "add",
    "all",
    "first",
    "one",
    "execute",
    "commit",
    "rollback",
    "flush",
    "refresh",
    "scalar",
    "scalars",
    "scalar_one",
    "update",
    "delete",
    "items",
    "keys",
    "values",
    "append",
    "extend",
    "join",
    "split",
    "format",
    "query",
    "filter",
    "where",
    "close",
    "read",
    "write",
    "send",
    "json",
    "copy",
    "pop",
    "run",
    "start",
    "stop",
    "save",
    "load",
    "set",
    "put",
    "post",
    "patch",
    "replace",
    "strip",
    "lower",
    "upper",
    "encode",
    "decode",
    "isoformat",
    "model_dump",
    "model_validate",
    "dict",
    "count",
    "index",
    "sort",
    "remove",
    "clear",
    "open",
}
URL_RE = re.compile(r"https?://([a-zA-Z0-9.-]+)")
SQL_TABLE_RE = re.compile(r"\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-z_][a-z0-9_]*)", re.I)


@dataclass
class Func:
    id: str
    name: str
    qualname: str
    module: str
    file: str
    line: int
    end_line: int
    node: ast.AST
    cls: str | None = None
    hash: str = ""
    calls: dict = field(default_factory=dict)  # target -> first line
    deps: dict = field(default_factory=dict)  # target -> first line
    reads: dict = field(default_factory=dict)  # target -> first line
    writes: dict = field(default_factory=dict)  # target -> first line
    enqueues: dict = field(default_factory=dict)  # target -> first line
    externals: dict = field(default_factory=dict)  # target -> first line
    http: list = field(default_factory=list)  # (method, path, service host, line): calls to other services
    routes: list = field(default_factory=list)  # (method, path, router_var)


@dataclass
class Module:
    name: str
    file: str
    tree: ast.Module
    lines: list = field(default_factory=list)
    imports: dict = field(default_factory=dict)  # local name -> fully qualified (module or module.symbol)
    ext_imports: dict = field(default_factory=dict)  # local name -> external label
    routers: dict = field(default_factory=dict)  # var -> prefix
    funcs: dict = field(default_factory=dict)  # qualname -> Func


def _module_name(path: Path, root: Path) -> str:
    """Dotted module name: climb while the folder is a package."""
    parts = [path.stem] if path.stem != "__init__" else []
    d = path.parent
    while (d / "__init__.py").exists() and d != root.parent:
        parts.insert(0, d.name)
        d = d.parent
    return ".".join(parts) or path.stem


def _resolve_relative(module: str, is_pkg: bool, level: int, target: str | None) -> str:
    base = module.split(".")
    if not is_pkg:
        base = base[:-1]
    if level > 1:
        base = base[: len(base) - (level - 1)]
    return ".".join([*base, *([target] if target else [])])


def _hash(node: ast.AST) -> str:
    body = node.body if hasattr(node, "body") else node
    try:
        src = ast.unparse(ast.Module(body=list(body), type_ignores=[])) if isinstance(body, list) else ast.unparse(body)
    except Exception:
        src = ast.dump(node)
    sig = ast.unparse(node.args) if hasattr(node, "args") else ""
    return hashlib.sha1((sig + "\n" + src).encode()).hexdigest()[:12]


def _str_const(n: ast.AST | None) -> str | None:
    if isinstance(n, ast.Constant) and isinstance(n.value, str):
        return n.value
    if isinstance(n, ast.JoinedStr):
        out = []
        for v in n.values:
            out.append(v.value if isinstance(v, ast.Constant) else "{}")
        return "".join(out)
    return None


def find_python_files(repo: Path) -> list[Path]:
    out = []
    for dirpath, dirnames, filenames in source_walk(repo):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        for f in filenames:
            if f.endswith(".py") and not f.startswith("test_") and f != "conftest.py":
                out.append(Path(dirpath) / f)
    return out


def find_test_files(repo: Path) -> list[Path]:
    out = []
    for dirpath, dirnames, filenames in source_walk(repo):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS - {"tests", "test"} and not d.startswith(".")]
        in_tests = any(part in ("tests", "test") for part in Path(dirpath).relative_to(repo).parts)
        for f in filenames:
            if f.endswith(".py") and (in_tests or f.startswith("test_") or f.endswith("_test.py") or f == "conftest.py"):
                out.append(Path(dirpath) / f)
    return out


def _analyze_tests(repo: Path, modules: dict, by_qual: dict) -> list:
    """Each test: the HTTP calls it makes and the app functions it calls, through its helpers too."""
    tmods: dict[str, Module] = {}
    for path in find_test_files(repo):
        try:
            text, tree = _parse(path)
        except SyntaxError:
            continue
        name = _module_name(path, repo)
        tmods[name] = Module(name=name, file=str(path.relative_to(repo)), tree=tree, lines=text.splitlines())
    every = {**modules, **tmods}
    funcs = {}
    for m in tmods.values():
        _collect_imports(m, every)
        for n in m.tree.body:
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                funcs[f"{m.name}.{n.name}"] = (m, n)
            elif isinstance(n, ast.ClassDef):  # helper classes (an API client): constructor + methods
                for b in n.body:
                    if isinstance(b, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        funcs[f"{m.name}.{n.name}.{b.name}"] = (m, b)
    test_methods = collections.defaultdict(list)
    for q in funcs:
        if q.count(".") >= 2 and q.split(".")[-2][:1].isupper():
            test_methods[q.split(".")[-1]].append(q)
    info = {}
    for q, (m, fn) in funcs.items():
        http, app_calls, helpers = [], set(), set()
        for n in ast.walk(fn):
            if not isinstance(n, ast.Call):
                continue
            f = n.func
            if isinstance(f, ast.Attribute) and f.attr in HTTP_METHODS and n.args:
                path = _str_const(n.args[0])
                if path and path.startswith("/"):
                    http.append({"method": f.attr.upper(), "path": path, "line": n.lineno})
            if isinstance(f, ast.Name):
                local = f"{m.name}.{f.id}"
                imp = m.imports.get(f.id)
                for cand in (local, imp, f"{local}.__init__", f"{imp}.__init__"):
                    if cand in funcs:
                        helpers.add(cand)
                        break
                else:
                    if imp in by_qual:
                        app_calls.add(by_qual[imp].id)
            elif isinstance(f, ast.Attribute):
                imp = m.imports.get(f.value.id) if isinstance(f.value, ast.Name) else None
                if imp and f"{imp}.{f.attr}" in by_qual:
                    app_calls.add(by_qual[f"{imp}.{f.attr}"].id)
                elif len(test_methods.get(f.attr, [])) == 1 and f.attr not in HTTP_METHODS:
                    helpers.add(test_methods[f.attr][0])  # api.login(...): the only helper class with that method
        # pytest fixtures used as parameters count as helpers
        for a in fn.args.args:
            for cand in (f"{m.name}.{a.arg}", *[k for k in funcs if k.endswith("." + a.arg) and k.split(".")[-2] == "conftest"]):
                if cand in funcs:
                    helpers.add(cand)
        info[q] = {"http": http, "calls": app_calls, "helpers": helpers}
    tests = []
    for q, (m, fn) in funcs.items():
        if not fn.name.startswith("test"):
            continue
        seen, stack, http, calls = {q}, [q], [], set()
        while stack:
            x = stack.pop()
            http += info[x]["http"]
            calls |= info[x]["calls"]
            for h in info[x]["helpers"]:
                if h not in seen:
                    seen.add(h)
                    stack.append(h)
        tests.append(
            {
                "id": f"test:{q}",
                "name": fn.name,
                "kind": "test",
                "lang": "py",
                "file": m.file,
                "line": fn.lineno,
                "endLine": getattr(fn, "end_lineno", fn.lineno),
                "group": m.name,
                "hash": _hash(fn),
                "doc": ast.get_docstring(fn) or _leading_comment(m.lines, fn.lineno),
                "code": _code(m.lines, fn),
                "codeStart": min([fn.lineno, *[d.lineno for d in fn.decorator_list]]),
                "http": http,
                "calls": sorted(calls),
                "helpers": sorted(h.split(".")[-1] for h in seen - {q}),
            }
        )
    return tests


def dependencies(*roots):
    for root in roots:
        if root is None:
            continue
        for n in ast.walk(root):
            if isinstance(n, ast.Call) and ast.unparse(n.func).split(".")[-1] in {"Depends", "Security"} and n.args:
                arg = n.args[0]
                yield ast.unparse(arg.func if isinstance(arg, ast.Call) else arg)


ROUTE_DECORATORS = {"route", "api_route", "get", "post", "put", "patch", "delete", "head", "options", "websocket"}


def decorator_guards(fn):
    """Other decorators on a route: Flask @login_required, @jwt_required(), @roles_required('admin'), @auth.login_required."""
    out = []
    for d in fn.decorator_list:
        target = d.func if isinstance(d, ast.Call) else d
        name = ast.unparse(target)
        if name.split(".")[-1] in ROUTE_DECORATORS or name.split(".")[-1] in {"Depends", "Security"}:
            continue
        out.append(ast.unparse(d))
    return out


def mongo_queries(f):
    reads = {"find", "find_one", "count_documents", "aggregate", "distinct"}
    writes = {"insert_one", "insert_many", "delete_one", "delete_many", "update_one", "update_many", "bulk_write", "replace_one", "find_one_and_update"}
    for n in ast.walk(f.node):
        if not isinstance(n, ast.Call) or not isinstance(n.func, ast.Attribute) or n.func.attr not in reads | writes:
            continue
        ref = n.func.value
        if isinstance(ref, ast.Subscript) and isinstance(ref.slice, ast.Constant) and isinstance(ref.slice.value, str):
            name = ref.slice.value
        elif isinstance(ref, ast.Attribute) and "db" in ast.unparse(ref.value).lower():
            name = ref.attr
        else:
            continue
        yield {"source": f.id, "target": "table:" + name, "line": n.lineno, "kind": "reads" if n.func.attr in reads else "writes", "connection": ast.unparse(ref.value)}


_PARSED: dict = {}  # path -> (size and modified time, text, tree): a run after an edit parses only the changed files


def _parse(path: Path):
    """Read and parse one file, reusing the tree when the file has not changed (trees are only read, never changed)."""
    st = path.stat()
    key = (st.st_size, st.st_mtime_ns)
    hit = _PARSED.get(path)
    if hit and hit[0] == key:
        return hit[1], hit[2]
    text = path.read_text(encoding="utf-8", errors="replace")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        tree = ast.parse(text, filename=str(path))
    _PARSED[path] = (key, text, tree)
    return text, tree


def analyze(repo: Path) -> dict:
    """Map the Python code under `repo`: {"nodes", "edges", "tests", "parseErrors"}."""
    repo = repo.resolve()
    modules: dict[str, Module] = {}
    parse_errors = []
    files = list(find_python_files(repo))
    for done, path in enumerate(files, 1):
        progress.stage("reading Python", done, len(files))
        try:
            text, tree = _parse(path)
        except SyntaxError as e:
            parse_errors.append({"file": str(path.relative_to(repo)), "line": e.lineno, "message": e.msg})
            continue
        name = _module_name(path, repo)
        modules[name] = Module(name=name, file=str(path.relative_to(repo)), tree=tree, lines=text.splitlines())

    models: dict[str, str] = {}  # qualified class name -> table
    for m in modules.values():
        _collect_imports(m, modules)
        _collect_defs(m, models)

    by_qual = {f"{m.name}.{q}": f for m in modules.values() for q, f in m.funcs.items()}
    job_handlers: dict[str, str] = {}  # job kind -> func id
    mounts: list = []  # (module_of_router, router_var, prefix)

    methods: dict[str, list[str]] = {}
    for f in by_qual.values():
        if f.cls and not f.name.startswith("__"):
            methods.setdefault(f.name, []).append(f.id)
    unique_methods = {k: v[0] for k, v in methods.items() if len(v) == 1 and k not in COMMON_METHODS}
    for m in modules.values():
        _collect_module_level(m, modules, by_qual, job_handlers, mounts)
        for f in m.funcs.values():
            _analyze_body(f, m, modules, by_qual, models, unique_methods)

    # ---- routes: router prefix + mount prefix(es)
    mount_prefixes: dict[tuple, list[str]] = {}
    mount_guards = {}
    for mod, var, prefix, guards in mounts:
        mount_guards[mod, var, prefix] = guards
        mount_prefixes.setdefault((mod, var), []).append(prefix)

    referenced: set[str] = set()
    for m in modules.values():
        for n in ast.walk(m.tree):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load) and (fid := _resolve_name(n.id, m, by_qual)):
                referenced.add(fid)
            elif isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name):
                q = m.imports.get(n.value.id)
                if q and f"{q}.{n.attr}" in by_qual:
                    referenced.add(by_qual[f"{q}.{n.attr}"].id)

    router_guards = {
        (m.name, t.id): list(dependencies(*a.value.keywords))
        for m in modules.values()
        for a in m.tree.body
        if isinstance(a, ast.Assign) and isinstance(a.value, ast.Call) and ast.unparse(a.value.func).split(".")[-1] in ("APIRouter", "FastAPI", "Flask", "Blueprint")
        for t in a.targets
        if isinstance(t, ast.Name)
    }
    nodes, edges = [], []
    for f in by_qual.values():
        m = modules[f.module]
        entry = bool(getattr(f.node, "decorator_list", None)) or f.id in referenced
        kind = "handler" if f.routes else ("service" if ".services." in f".{f.module}." else "function")
        nodes.append(
            {
                "id": f.id,
                "name": f.qualname,
                "kind": kind,
                "lang": "py",
                "file": m.file,
                "line": f.line,
                "endLine": f.end_line,
                "group": f.module,
                "hash": f.hash,
                "referenced": entry,
                "doc": ast.get_docstring(f.node) or _leading_comment(m.lines, f.line),
                "code": _code(m.lines, f.node),
                "codeStart": min([f.node.lineno, *[d.lineno for d in getattr(f.node, "decorator_list", [])]]),
                "moduleDoc": ast.get_docstring(m.tree),
            }
        )
        edges.extend(mongo_queries(f))
        for method, path, var in f.routes:
            if var == "app" or var not in m.routers:
                prefixes = [""]
                router_prefix = ""
            else:
                prefixes = mount_prefixes.get((m.name, var), [""])
                router_prefix = m.routers.get(var, "")
            for p in prefixes:
                full = _join(p, router_prefix, path)
                eid = f"ep:{method.upper()} {full}"
                nodes.append(
                    {
                        "id": eid,
                        "name": f"{method.upper()} {full}",
                        "kind": "endpoint",
                        "lang": "http",
                        "method": method.upper(),
                        "path": full,
                        "file": m.file,
                        "line": f.line,
                        "group": m.name,
                        "hash": f.hash,
                        "guards": router_guards.get((m.name, var), []) + mount_guards.get((m.name, var, p), []) + list(dependencies(f.node.args, *f.node.decorator_list)) + decorator_guards(f.node),
                    }
                )
                edges.append({"source": eid, "target": f.id, "kind": "handles"})
        for c, ln in f.deps.items():
            edges.append({"source": f.id, "target": c, "kind": "depends", "line": ln})
        for c, ln in f.calls.items():
            edges.append({"source": f.id, "target": c, "kind": "calls", "line": ln})
        for t, ln in f.writes.items():
            edges.append({"source": f.id, "target": f"table:{t}", "kind": "writes", "line": ln})
        for t, ln in f.reads.items():
            if t not in f.writes:
                edges.append({"source": f.id, "target": f"table:{t}", "kind": "reads", "line": ln})
        for k, ln in f.enqueues.items():
            edges.append({"source": f.id, "target": f"job:{k}", "kind": "enqueues", "line": ln})
        for x, ln in f.externals.items():
            edges.append({"source": f.id, "target": f"ext:{x}", "kind": "external", "line": ln})

    model_file = {}
    for m in modules.values():
        for n in m.tree.body:
            if isinstance(n, ast.ClassDef) and f"{m.name}.{n.name}" in models:
                model_file[models[f"{m.name}.{n.name}"]] = (m.file, n.lineno, n.name, _hash(n), ast.get_docstring(n) or _leading_comment(m.lines, n.lineno), _code(m.lines, n))
    tables = {e["target"][6:] for e in edges if e["target"].startswith("table:")} | set(models.values())
    for t in tables:
        file, line, cls, h, doc, code = model_file.get(t, (None, None, None, "", None, None))
        nodes.append(
            {
                "id": f"table:{t}",
                "name": t,
                "kind": "table",
                "lang": "sql",
                "file": file,
                "line": line,
                "model": cls,
                "group": "database",
                "hash": h,
                "doc": doc,
                "code": code,
                "codeStart": line,
            }
        )
    for k in {e["target"][4:] for e in edges if e["target"].startswith("job:")} | set(job_handlers):
        nodes.append({"id": f"job:{k}", "name": f"job: {k}", "kind": "job", "lang": "queue", "group": "jobs"})
        if k in job_handlers:
            edges.append({"source": f"job:{k}", "target": job_handlers[k], "kind": "runs"})
    for x in {e["target"][4:] for e in edges if e["target"].startswith("ext:")}:
        nodes.append({"id": f"ext:{x}", "name": x, "kind": "external", "lang": "ext", "group": "external"})

    http = [
        {"source": f.id, "method": meth, "path": path, "serviceHost": host, "line": ln, "server": True}
        for m in modules.values() for f in m.funcs.values() for meth, path, host, ln in f.http
    ]
    return {"nodes": nodes, "edges": edges, "httpCalls": http, "tests": _analyze_tests(repo, modules, by_qual), "parseErrors": parse_errors}


MAX_CODE_LINES = 90


def _code(lines: list, node: ast.AST) -> str:
    start = min([node.lineno, *[d.lineno for d in getattr(node, "decorator_list", [])]])
    end = getattr(node, "end_lineno", node.lineno)
    out = lines[start - 1 : min(end, start - 1 + MAX_CODE_LINES)]
    if end - start + 1 > MAX_CODE_LINES:
        out.append(f"    # … {end - start + 1 - MAX_CODE_LINES} more lines")
    return "\n".join(out)


def _leading_comment(lines: list, line: int) -> str | None:
    i, out = line - 2, []
    while i >= 0 and (lines[i].strip().startswith("#") or lines[i].strip().startswith("@")):
        if lines[i].strip().startswith("#"):
            out.insert(0, lines[i].strip().lstrip("#").strip())
        i -= 1
    return " ".join(out) or None


def _join(*parts: str) -> str:
    s = "/".join(p.strip("/") for p in parts if p and p.strip("/"))
    return "/" + s


def _collect_imports(m: Module, modules: dict[str, Module]) -> None:
    is_pkg = m.file.endswith("__init__.py")
    for n in ast.walk(m.tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                top = a.name.split(".")[0]
                local = a.asname or top
                if a.name in modules or any(k.startswith(a.name + ".") for k in modules):
                    m.imports[local] = a.name if a.asname else top
                elif top in EXTERNAL_MODULES:
                    m.ext_imports[local] = EXTERNAL_MODULES[top]
        elif isinstance(n, ast.ImportFrom):
            base = _resolve_relative(m.name, is_pkg, n.level, n.module) if n.level else (n.module or "")
            top = base.split(".")[0]
            for a in n.names:
                local = a.asname or a.name
                if f"{base}.{a.name}" in modules:
                    m.imports[local] = f"{base}.{a.name}"  # a submodule
                elif base in modules:
                    m.imports[local] = f"{base}.{a.name}"  # a symbol
                elif top in EXTERNAL_MODULES:
                    m.ext_imports[local] = EXTERNAL_MODULES[top]


def _collect_defs(m: Module, models: dict[str, str]) -> None:
    def add(fn, cls=None):
        q = f"{cls}.{fn.name}" if cls else fn.name
        m.funcs[q] = Func(
            id=f"py:{m.name}.{q}",
            name=fn.name,
            qualname=q,
            module=m.name,
            file=m.file,
            line=fn.lineno,
            end_line=getattr(fn, "end_lineno", fn.lineno),
            node=fn,
            cls=cls,
            hash=_hash(fn),
        )

    for n in m.tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            add(n)
        elif isinstance(n, ast.ClassDef):
            for b in n.body:
                if isinstance(b, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__tablename__" for t in b.targets):
                    t = _str_const(b.value)
                    if t:
                        models[f"{m.name}.{n.name}"] = t
                if isinstance(b, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    add(b, n.name)
        elif isinstance(n, ast.Assign) and isinstance(n.value, ast.Call):
            fn = n.value.func
            fname = fn.id if isinstance(fn, ast.Name) else fn.attr if isinstance(fn, ast.Attribute) else ""
            if fname in ("APIRouter", "Blueprint"):
                prefix = next((_str_const(k.value) for k in n.value.keywords if k.arg in ("prefix", "url_prefix")), "") or ""
                for t in n.targets:
                    if isinstance(t, ast.Name):
                        m.routers[t.id] = prefix
            if fname in ("FastAPI", "Flask"):
                for t in n.targets:
                    if isinstance(t, ast.Name):
                        m.routers[t.id] = ""


PY_HTTP_VERBS = {"get": "GET", "post": "POST", "put": "PUT", "patch": "PATCH", "delete": "DELETE"}


def _env_default(name: str, m: Module) -> str | None:
    """USER = os.getenv('USER_HOST', 'user') at module level -> 'user'."""
    for top in m.tree.body:
        if isinstance(top, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in top.targets):
            v = top.value
            if isinstance(v, ast.Call) and ast.unparse(v.func) in ("os.getenv", "os.environ.get", "getenv") and len(v.args) > 1:
                return _str_const(v.args[1])
            return _str_const(v)
    return None


def _service_call(call: ast.Call, m: Module) -> tuple[str, str] | None:
    """requests.get('http://{user}:8080/check/{id}'.format(user=USER, ...)) or f'http://{CART}:8080/cart/{id}'
    -> ('user', '/check/{}'): a call to another service of this system, named by its host."""
    if not call.args:
        return None
    a, host_expr, url = call.args[0], None, None
    if isinstance(a, ast.Call) and isinstance(a.func, ast.Attribute) and a.func.attr == "format" and (tpl := _str_const(a.func.value)):
        mm = re.match(r"^https?://\{(\w*)\}(?::\d+)?(/.*)?$", tpl)
        if not mm:
            return None
        kw = {k.arg: k.value for k in a.keywords}
        host_expr = kw.get(mm.group(1)) if mm.group(1) else (a.args[0] if a.args else None)
        url = mm.group(2) or "/"
    elif isinstance(a, ast.JoinedStr) and len(a.values) >= 2 and isinstance(a.values[1], ast.FormattedValue):
        head = _str_const(a.values[0]) or ""
        if not re.match(r"^https?://$", head):
            return None
        host_expr = a.values[1].value
        url = "".join(_str_const(v) or "" if isinstance(v, ast.Constant) else "{}" for v in a.values[2:])
        url = re.sub(r"^:\d+", "", url) or "/"
    if host_expr is None or url is None:
        return None
    host = _env_default(host_expr.id, m) if isinstance(host_expr, ast.Name) else None
    host = host or (host_expr.id.lower().removesuffix("_host") if isinstance(host_expr, ast.Name) else None)
    return (host, re.sub(r"\{\w*\}", "{}", url)) if host else None


def _resolve_name(name: str, m: Module, by_qual: dict, cls: str | None = None) -> str | None:
    """A bare name in module m -> function id, if it is one we know."""
    if f"{m.name}.{name}" in by_qual:
        return by_qual[f"{m.name}.{name}"].id
    q = m.imports.get(name)
    if q and q in by_qual:
        return by_qual[q].id
    return None


def _model_of(name: str, m: Module, models: dict) -> str | None:
    if f"{m.name}.{name}" in models:
        return models[f"{m.name}.{name}"]
    q = m.imports.get(name)
    return models.get(q) if q else None


def _collect_module_level(m: Module, modules, by_qual, job_handlers, mounts) -> None:
    # job handler tables: HANDLERS = {"kind": func}
    for n in m.tree.body:
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.Dict):
            names = [t.id for t in n.targets if isinstance(t, ast.Name)]
            if any("HANDLER" in x.upper() or "TASK" in x.upper() for x in names):
                for k, v in zip(n.value.keys, n.value.values, strict=False):
                    ks = _str_const(k)
                    if ks and isinstance(v, ast.Name):
                        fid = _resolve_name(v.id, m, by_qual)
                        if fid:
                            job_handlers[ks] = fid
    # router mounts: app.include_router(x.router, prefix=...), including `for r in (a, b): ...`
    loops: dict[str, list[str]] = {}
    for n in ast.walk(m.tree):
        if isinstance(n, ast.For) and isinstance(n.target, ast.Name) and isinstance(n.iter, (ast.Tuple, ast.List)):
            loops[n.target.id] = [e.id for e in n.iter.elts if isinstance(e, ast.Name)]
    for n in ast.walk(m.tree):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "include_router" and n.args:
            prefix = next((_str_const(k.value) for k in n.keywords if k.arg == "prefix"), "") or ""
            arg = n.args[0]
            targets = []
            if isinstance(arg, ast.Attribute) and isinstance(arg.value, ast.Name):
                names = loops.get(arg.value.id, [arg.value.id])
                targets = [(m.imports.get(x, x), arg.attr) for x in names]
            elif isinstance(arg, ast.Name):
                q = m.imports.get(arg.id)
                if q:
                    mod, _, var = q.rpartition(".")
                    targets = [(mod, var)]
                elif arg.id in m.routers:
                    targets = [(m.name, arg.id)]
            for mod, var in targets:
                mounts.append((mod, var, prefix, list(dependencies(*n.keywords))))


def _analyze_body(f: Func, m: Module, modules, by_qual, models, unique_methods=None) -> None:
    fn = f.node
    # routes from decorators
    for d in fn.decorator_list:
        if (
            isinstance(d, ast.Call)
            and isinstance(d.func, ast.Attribute)
            and d.func.attr in HTTP_METHODS
            and isinstance(d.func.value, ast.Name)
            and (d.func.value.id in m.routers or d.func.value.id == "app")
        ):
            path = _str_const(d.args[0]) if d.args else ""
            f.routes.append((d.func.attr, path or "", d.func.value.id))
        # FastAPI api_route, and Flask @app.route / @blueprint.route (GET unless methods= says otherwise)
        if isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and d.func.attr in ("api_route", "route") and isinstance(d.func.value, ast.Name):
            path = _str_const(d.args[0]) if d.args else ""
            path = re.sub(r"<(?:\w+:)?(\w+)>", r"{\1}", path or "")  # Flask <int:id> -> {id}
            methods = [_str_const(e) for k in d.keywords if k.arg == "methods" and isinstance(k.value, (ast.List, ast.Tuple)) for e in k.value.elts]
            for s in [x for x in methods if x] or (["GET"] if d.func.attr == "route" else []):
                f.routes.append((s.lower(), path, d.func.value.id))
    # Depends(x) in parameters
    for default in [*fn.args.defaults, *fn.args.kw_defaults, *fn.decorator_list]:
        for n in ast.walk(default) if default else []:
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in ("Depends", "Security") and n.args:
                a = n.args[0].func if isinstance(n.args[0], ast.Call) else n.args[0]
                if isinstance(a, ast.Name) and (fid := _resolve_name(a.id, m, by_qual)):
                    f.deps.setdefault(fid, fn.lineno)
    for n in ast.walk(fn):
        if isinstance(n, ast.Call):
            func = n.func
            target = None
            if isinstance(func, ast.Name):
                target = _resolve_name(func.id, m, by_qual)
                tbl = _model_of(func.id, m, models)
                if tbl:
                    f.writes.setdefault(tbl, getattr(n, "lineno", fn.lineno))  # Model(...) builds a row to insert
                if func.id in WRITE_CALLS:
                    for a in n.args:
                        if isinstance(a, ast.Name) and (t := _model_of(a.id, m, models)):
                            f.writes.setdefault(t, getattr(n, "lineno", fn.lineno))
                if func.id == "enqueue" or (target and target.endswith(".enqueue")):
                    k = next((s for a in n.args if (s := _str_const(a))), None)
                    if k:
                        f.enqueues.setdefault(k, n.lineno)
                if func.id in m.ext_imports:
                    f.externals.setdefault(m.ext_imports[func.id], getattr(n, "lineno", fn.lineno))
            elif isinstance(func, ast.Attribute):
                base = func.value
                if isinstance(base, ast.Name):
                    q = m.imports.get(base.id)
                    if q and f"{q}.{func.attr}" in by_qual:
                        target = by_qual[f"{q}.{func.attr}"].id
                    elif base.id in ("self", "cls") and f.cls and f"{m.name}.{f.cls}.{func.attr}" in by_qual:
                        target = by_qual[f"{m.name}.{f.cls}.{func.attr}"].id
                    elif base.id in m.ext_imports:
                        svc = _service_call(n, m) if func.attr in PY_HTTP_VERBS else None
                        if svc:
                            f.http.append((PY_HTTP_VERBS[func.attr], svc[1], svc[0], n.lineno))
                        else:
                            f.externals.setdefault(m.ext_imports[base.id], getattr(n, "lineno", fn.lineno))
                    if func.attr == "enqueue" and q:
                        k = next((s for a in n.args if (s := _str_const(a))), None)
                        if k:
                            f.enqueues.setdefault(k, n.lineno)
                if target is None and unique_methods and func.attr in unique_methods:
                    target = unique_methods[func.attr]  # obj.method(): the only class in the project with that method
                if func.attr in ("basic_publish", "publish_message") or (func.attr == "send_task" and n.args):
                    # RabbitMQ (pika) and Celery: work handed to another process through a queue
                    kw = {k.arg: k.value for k in n.keywords}
                    consts = {t.id: _str_const(st.value) for c in ast.walk(m.tree) if isinstance(c, ast.ClassDef) for st in c.body if isinstance(st, ast.Assign) for t in st.targets if isinstance(t, ast.Name)}
                    val = lambda x, consts=consts: _str_const(x) or (consts.get(x.attr) if isinstance(x, ast.Attribute) else None)  # noqa: E731
                    name = next((v for x in (kw.get("routing_key"), kw.get("exchange"), n.args[0] if n.args else None) if x is not None and (v := val(x))), "rabbitmq")
                    f.enqueues.setdefault(name, n.lineno)
                if func.attr in WRITE_CALLS:
                    for a in n.args:
                        if isinstance(a, ast.Name) and (t := _model_of(a.id, m, models)):
                            f.writes.setdefault(t, getattr(n, "lineno", fn.lineno))
            if target and target != f.id:
                f.calls.setdefault(target, n.lineno)
        elif isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
            if t := _model_of(n.id, m, models):
                f.reads.setdefault(t, getattr(n, "lineno", fn.lineno))
            if n.id in m.ext_imports:
                f.externals.setdefault(m.ext_imports[n.id], getattr(n, "lineno", fn.lineno))
        elif isinstance(n, ast.Constant) and isinstance(n.value, str):
            s = n.value
            for host in URL_RE.findall(s):
                if "googleapis" in host or "youtube" in host or "google.com" in host:
                    f.externals.setdefault("Google / YouTube API", getattr(n, "lineno", fn.lineno))
            if re.search(r"\b(SELECT|UPDATE|INSERT|DELETE)\b", s):
                for t in SQL_TABLE_RE.findall(s):
                    (f.writes if re.search(r"\b(UPDATE|INSERT|DELETE)\b", s) else f.reads).setdefault(t, getattr(n, "lineno", fn.lineno))
    # module-level SQL constants used by name (e.g. CLAIM_SQL)
    for n in ast.walk(fn):
        if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
            for top in m.tree.body:
                if isinstance(top, ast.Assign) and any(isinstance(t, ast.Name) and t.id == n.id for t in top.targets):
                    for c in ast.walk(top.value):
                        if isinstance(c, ast.Constant) and isinstance(c.value, str) and re.search(r"\b(SELECT|UPDATE|INSERT|DELETE)\b", c.value):
                            for t in SQL_TABLE_RE.findall(c.value):
                                (f.writes if re.search(r"\b(UPDATE|INSERT|DELETE)\b", c.value) else f.reads).setdefault(t, getattr(n, "lineno", fn.lineno))
    if set(f.externals) - {"HTTP"}:
        f.externals.pop("HTTP", None)


if __name__ == "__main__":
    import json
    import sys

    print(json.dumps(analyze(Path(sys.argv[1])), indent=1))
