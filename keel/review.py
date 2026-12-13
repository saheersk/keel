"""Static review signals. Findings are prompts for review, not runtime guarantees."""

import ast
import re


def access(n, auth, implicit):
    guards = n.get("guards", [])
    names = auth.get("roleMiddleware", ["requireRole", "checkRole", "hasPermission", "require_admin"])
    roles = []
    for g in guards:
        if g.split("(")[0].split(".")[-1] in names:
            roles.extend(re.findall(r"""['"]([\w:.-]+)['"]""", g) or [g])
    signed = implicit or any(g.split("(")[0].split(".")[-1] in auth.get("middleware", ["verifyToken"]) for g in guards)
    n["roles"] = roles
    n["access"] = ", ".join(roles) + " only" if roles else "Signed in" if signed else "No sign-in detected"
    return bool(roles or signed)


def flow_checks(n, nodes, out, flow, writes, cfg, custom, make):
    result = []

    def note(rule, level, title, detail, fix):
        if not any(f["rule"] == rule for f in result):
            result.append(make(rule, rule.split(".")[0], level, n, title, title + ". Review this request path.", detail, fix))

    if n["access"] == "Signed in" and (writes or n["method"] == "DELETE"):
        note("security.write-without-role", "medium", "A signed-in user may be able to change data", "No role middleware detected.", "Check permissions before making this change.")
    tenancy = cfg.get("tenancy", {})
    for x in sorted(flow):
        unit = nodes[x]
        code = unit.get("code") or ""
        for e in out[x]:
            src = e.get("connection")
            if not src:
                continue
            allowed = tenancy.get("pythonDb" if unit.get("lang") == "py" else "requestConnection", [])
            if allowed and not any(src == v or src.startswith(v + "(") for v in allowed):
                note(
                    "security.global-model",
                    "high",
                    "This query may use the wrong customer's database",
                    f"{unit['name']} uses {src} at line {e['line']}.",
                    "Pass the request-scoped connection through the call chain.",
                )
                break
        if (
            tenancy.get("checkOwner")
            and re.search(r":\w+|\{\w+\}", n["path"])
            and re.search(r"findById\(|findOne\(\s*\{\s*_id", code)
            and not re.search(r"owner|account|tenant", code, re.I)
        ):
            note(
                "security.owner-check",
                "medium",
                "Check that the caller owns this record",
                f"ID lookup in {unit['name']} without an obvious ownership filter.",
                "Verify ownership or scope the lookup to the caller.",
            )
        if any(e.get("connection") for e in out[x]) and re.search(r"\.(find|aggregate)\(", code) and not re.search(r"\.limit\(|\$limit|limit\s*=", code):
            note("performance.unbounded-list", "medium", "A request could read the entire collection", unit["name"], "Set a page size and return a cursor.")
    for rule in custom:
        missing = set(rule.get("mustAlsoWrite", [])) - set(writes)
        if missing and rule.get("id") and set(rule.get("whenWrites", [])).intersection(writes):
            result.append(
                make(
                    "custom." + rule["id"],
                    rule.get("category", "custom"),
                    rule.get("severity") if rule.get("severity") in ("low", "medium", "high") else "medium",
                    n,
                    rule.get("title", rule["id"]),
                    "A related record may be missing.",
                    "Expected writes to " + ", ".join(sorted(missing)),
                    "Write the related records in the same transaction.",
                )
            )
    return result


def from_args(fn, expr):
    if not fn or not expr:
        return False
    names = {a.arg for a in fn.args.args + fn.args.kwonlyargs} - {"self", "cls"}

    def uses(n):
        return any(isinstance(x, ast.Name) and x.id in names for x in ast.walk(n))

    for n in sorted(ast.walk(fn), key=lambda x: getattr(x, "lineno", 0)):
        if isinstance(n, ast.Assign) and n.lineno <= expr.lineno and uses(n.value):
            names.update(t.id for t in n.targets if isinstance(t, ast.Name))
    return uses(expr)


def python_checks(n, fn, offset, make):
    if not fn:
        return []
    res = []
    for c in ast.walk(fn):
        if not isinstance(c, ast.Call):
            continue
        name = ast.unparse(c.func)

        def note(rule, level, title, fix, c=c, name=name):
            line = c.lineno + offset
            f = make(rule, rule.split(".")[0], level, n, title, title + ".", f"{name} at line {line}.", fix, line=line)
            f["id"] += ":" + str(line) + ":" + str(c.col_offset)
            res.append(f)

        if isinstance(fn, ast.AsyncFunctionDef) and re.search(
            r"^(time\.sleep$|requests\.|subprocess\.run$|psycopg2\.|pymongo\.|(?:pd|pandas)\.read_|open\(.*\)\.read$|(?:client|db)\[.*\]\.(find|insert_one|update_one)$)", name
        ):
            note(
                "performance.blocking-in-async",
                "high",
                "This operation may stall all requests on the worker",
                "Use async I/O or run blocking work in a thread pool. Check the database driver.",
            )
        if re.search(r"^(requests|httpx|aiohttp)\.(get|post|put|delete|patch|request)$|\.(completions|responses)\.create$", name):
            if not any(k.arg == "timeout" for k in c.keywords):
                note("reliability.no-timeout", "medium", "An outside service could keep the request waiting", "Set a deadline on the request or client.")
            url = next((k.value for k in c.keywords if k.arg == "url"), next(iter(c.args[1:] if name.endswith(".request") else c.args), None))
            if n["kind"] == "handler" and from_args(fn, url) and not name.endswith(".create"):
                note("security.ssrf", "high", "A caller may control the destination of a server request", "Restrict destinations to approved services and validate redirects.")
    return res


JS_CHECKS = [
    ("reliability.foreach-async", "high", r"\.forEach\(\s*async\b", "The request can finish before this work completes", "Await a loop or use bounded concurrency."),
    ("performance.unbounded-fanout", "medium", r"Promise\.all\(\s*[\w.]+\.map\(", "A large list may use all connections at once", "Process in bounded batches."),
    (
        "security.raw-error-response",
        "medium",
        r"res(?:\.status\([^)]*\))?\.(?:send|json)\(\s*(?:err|error|e)\s*\)",
        "A caller may see internal error details",
        "Send a generic error with a reference ID.",
    ),
    (
        "performance.query-in-loop",
        "medium",
        r"\b(?:for|while)\s*\([^)]*\)[^}]*?await\s+[\w.]+\.(?:find\w*|aggregate|updateOne)\(",
        "Each item makes a database request",
        "Batch the database operations.",
    ),
    (
        "security.nosql-operator-injection",
        "high",
        r"\.(?:find\w*|updateOne|deleteOne)\(\s*(?:\{\s*\w+\s*:\s*)?(?:req\.(?:query|params|body)|query\b|body\b)",
        "Unvalidated input may change the query",
        "Validate each field and build a typed filter.",
    ),
    (
        "security.regex-injection",
        "medium",
        r"(?:\$regex\s*:\s*|new RegExp\(\s*)(?!escape)[a-zA-Z_]",
        "Search text may run as a pattern",
        "Escape literal searches and cap input length.",
    ),
]


def js_checks(n, code, make):
    res = []
    for rule, level, pattern, title, fix in JS_CHECKS:
        m = re.search(pattern, code)
        if m:
            res.append(make(rule, rule.split(".")[0], level, n, title, title + ".", f"Review {n['name']} for {rule}.", fix, line=n["line"] + code.count("\n", 0, m.start())))
    if n.get("floating"):
        res.append(
            make(
                "reliability.floating-promise",
                "reliability",
                "high",
                n,
                "Async work has no error handler",
                "A failure may interrupt the service.",
                "An async method is called as a standalone statement.",
                "Await or return it, or handle rejection explicitly.",
            )
        )
    return res
