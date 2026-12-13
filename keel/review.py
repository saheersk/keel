"""Static review signals. Findings are prompts for review, not runtime guarantees."""

import ast
import re

ARROW = re.compile(r"^\s*(?:async\s+)?(?:function\s*\w*\s*)?(?:\([^)]*\)|\w+)\s*(?:=>)?\s*\{?\s*(?:return\s+)?(?:await\s+)?")


def guard_name(g: str) -> str:
    """The middleware a guard calls: `verifyToken`, `Auth.verifyToken(req,res,next)` and
    `(req, res, next) => Auth.verifyToken(req, res, next)` all give `verifyToken`."""
    if "=>" in g or g.lstrip().startswith(("function", "async")):
        g = ARROW.sub("", g, count=1)
    return g.split("(")[0].split(".")[-1].strip()


# Express middleware that only counts as sign-in when nothing in keel.json says otherwise. The whole name must
# look like an auth check: app-wide logging, body parsing, CORS, cookies and passport setup never do.
EXPRESS_AUTH = re.compile(
    r"^(?:\w*auth\w*|verify\w*(?:token|jwt|user|session|login)\w*|\w*jwt\w*|\w*bearer\w*|ensure\w*(?:auth|login|logged|user|session)\w*|"
    r"require\w*(?:auth|login|user|session|sign)\w*|is_?(?:logged_?in|authenticated|auth\w*)|protect\w*|check_?(?:token|auth|jwt|user)\w*|validate_?(?:token|jwt|session))$",
    re.I,
)
NOT_AUTH = re.compile(r"^(?:require|session|initialize|cookie\w*|cors|helmet|morgan|json|urlencoded|text|raw|static|compression|logger|bodyParser|rateLimit\w*|limiter|csrf\w*|multer|upload\w*)$", re.I)


def express_auth_guard(g: str) -> bool:
    name = guard_name(g)
    if not name or NOT_AUTH.match(name) or re.search(r"optional|maybe|public|passport\.(?:initialize|session)", g, re.I):
        return False
    if name == "authenticate" and "passport." in g and re.search(r"['\"]anonymous['\"]", g):
        return False
    return bool(EXPRESS_AUTH.match(name))


CALL = re.compile(r"([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(")


def auth_copy(unit, nodes, out, auth, depth=2):
    """A sign-in middleware written in the project itself, under any name:
    `const requireUser = (req, res, next) => Auth.verifyToken(req, res, next)`. Its own code (or a helper
    it calls, two steps deep) calls a known sign-in check. Returns that check, or None."""
    configured = auth.get("middleware")
    code = strip_comments(unit.get("code") or "")
    if re.search(r"['\"]anonymous['\"]|optional", code, re.I):
        return None
    for m in CALL.finditer(code):
        callee = m.group(1)
        if callee.startswith(("res.", "console.", "this.")) or guard_name(callee) == unit["name"].split(".")[-1]:
            continue
        if (guard_name(callee) in configured) if configured else express_auth_guard(callee):
            return callee
    if depth > 1:
        for e in out.get(unit["id"], []):
            if e["kind"] == "calls" and e["target"] in nodes:
                hit = auth_copy(nodes[e["target"]], nodes, out, auth, depth - 1)
                if hit:
                    return hit
    return None


def access(n, auth, implicit):
    guards = n.get("guards", [])
    names = auth.get("roleMiddleware", ["requireRole", "checkRole", "hasPermission", "require_admin", "Roles", "HasRoles", "RequireRoles", "Permissions", "RequirePermissions"])
    roles = []
    for g in guards:
        if guard_name(g) in names:
            roles.extend((re.findall(r"""['"]([\w:.-]+)['"]""", g) or re.findall(r"[\w.]+", g.split("(", 1)[1])) if "(" in g else [g])
    signed = implicit or any(guard_name(g) in auth.get("middleware", ["verifyToken"]) for g in guards)
    n["roles"] = roles
    n["access"] = ", ".join(roles) + " only" if roles else "Signed in" if signed else "No sign-in detected"
    return bool(roles or signed)


def flow_checks(n, nodes, out, flow, writes, cfg, custom, make):
    result = []

    def note(rule, level, title, detail, fix, cause=None):
        """cause: the unit where the problem lives. Endpoints that share it are grouped into one finding later."""
        # one finding per cause: a harmless helper must not hide a dangerous one on the same endpoint
        if not any(f["rule"] == rule and f.get("cause") == cause for f in result):
            f = make(rule, rule.split(".")[0], level, n, title, title + ". Review this request path.", detail, fix)
            if cause:
                f["cause"] = cause
            result.append(f)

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
                    cause=x,
                )
                break
        if tenancy.get("checkOwner") and re.search(r":\w+|\{\w+\}", n["path"]) and _unscoped_lookup(strip_comments(code, unit.get("lang")), tenancy):
            note(
                "security.owner-check",
                "medium",
                "Check that the caller owns this record",
                f"ID lookup in {unit['name']} without an obvious ownership filter.",
                "Verify ownership or scope the lookup to the caller.",
                cause=x,
            )
        if any(e.get("connection") for e in out[x]) and _unbounded(strip_comments(code, unit.get("lang")), tenancy):
            note("performance.unbounded-list", "medium", "A request could read the entire collection", unit["name"], "Set a page size and return a cursor.", cause=x)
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


OWNER_FIELDS = r"owner\w*|user_?id|account_?id|tenant_?id|org\w*_?id|company_?id|created_?by|customer_?id|member_?id"


KEYED = r"_id|id|user_?id|owner\w*|account_?id|email|phone|slug|code|token"


def _unbounded(code: str, tenancy: dict) -> bool:
    """A list read whose result goes back to the caller, with no page size and no filter on a narrow key.
    `.find(x => ...)` on arrays, single-user lookups and helpers that only use the result inside are not flagged."""
    if re.search(r"\.limit\(|\$limit|limit\s*[:=]|\.paginate\(|\.cursor\(|\.stream\(", code):
        return False
    keyed = "|".join(map(re.escape, tenancy["narrowKeys"])) if tenancy.get("narrowKeys") else KEYED
    for m in re.finditer(r"(?:return\s+(?:await\s+)?|res\.(?:json|send)\(\s*(?:await\s+)?|=\s*(?:await\s+)?)[\w.]+\.(find|aggregate)\(\s*(\{[^)]*?\}|\[[\s\S]*?\]|\))", code):
        filt = m.group(2)
        if re.search(rf"[{{,]\s*['\"]?(?:{keyed})['\"]?\s*[:,}}]", filt, re.I):
            continue
        if m.group(0).lstrip().startswith("=") and not re.search(r"return\s+\w+\s*;?\s*$|res\.(?:json|send)\(", code, re.M):
            continue  # read into a variable that never goes back to the caller
        return True
    return False


def strip_comments(code: str, lang: str | None = None) -> str:
    """Drop comments so a word in a comment, or a commented-out check, does not count."""
    if lang == "py":
        return re.sub(r"(?m)^\s*#.*$|\s+#[^'\"\n]*$", "", code)
    code = re.sub(r"/\*[\s\S]*?\*/", "", code)
    return re.sub(r"(?m)(^|[^:'\"\\])//.*$", r"\1", code)


def _unscoped_lookup(code: str, tenancy: dict) -> bool:
    """A record loaded by id, with no owner field in the filter and no owner comparison after it."""
    if not re.search(r"findById\(|findOne\(\s*\{\s*_id", code):
        return False
    fields = tenancy.get("ownerFields") or OWNER_FIELDS
    filters = re.findall(r"\.(?:find\w*|update\w*|delete\w*)\(\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}", code)
    if any(re.search(rf"\b(?:{fields})\b\s*[:,}}]|\b(?:{fields})\s*$", f, re.I) for f in filters):
        return False
    # loaded first, then compared with the caller: `if (order.ownerId !== req.user.id)`
    return not re.search(rf"\.(?:{fields})\b[^\n;]*(?:!==?|===?)|(?:!==?|===?)[^\n;]*\.(?:{fields})\b", code, re.I)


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

        def note(rule, level, title, fix, c=c, name=name, confidence=None):
            line = c.lineno + offset
            f = make(rule, rule.split(".")[0], level, n, title, title + ".", f"{name} at line {line}.", fix, line=line, extra={"confidence": confidence} if confidence else None)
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
            if n["kind"] == "handler" and from_args(fn, url) and not name.endswith(".create") and not _py_host_fixed(fn, url, from_args):
                note("security.ssrf", "high", "A caller may control the destination of a server request", "Restrict destinations to approved services and validate redirects.", confidence="exact")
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
        r"\b(?:for|while)\s*\([^)]*\)[^}]*?await\s+[\w.]+(?:\.model\([^()]*\))?\.(?:find\w*|aggregate|updateOne)\(",
        "Each item makes a database request",
        "Batch the database operations.",
    ),
    (
        "security.regex-injection",
        "medium",
        r"(?:\$regex\s*:\s*|new RegExp\(\s*)(?!escape)[a-zA-Z_]",
        "Search text may run as a pattern",
        "Escape literal searches and cap input length.",
    ),
]


REQ = r"req(?:uest)?\.(?:query|params|body)"
SAFE_INPUT = r"\b(?:String|Number|ObjectId|Types\.ObjectId|parseInt|sanitize\w*|escape\w*)\(|\.(?:validate|parse|safeParse)\(|\bJoi\b|\bz\.object\(|celebrate|express-validator"
HTTP_CALL = re.compile(r"\b(axios(?:\.(?:get|post|put|patch|delete|request))?|fetch|got(?:\.(?:get|post|put|patch|delete))?|nodeFetch|https?\.(?:get|request))\s*\(")


def _args(code: str, start: int) -> str:
    """The text inside the call parentheses that open at `start`."""
    depth, i = 0, start
    while i < len(code):
        depth += {"(": 1, ")": -1}.get(code[i], 0)
        if depth == 0:
            return code[start + 1 : i]
        i += 1
    return code[start + 1 : start + 300]


def _nosql(code: str):
    """(severity, expression) for a query filter built from request data, or None.

    High only when request data reaches the filter directly or through a local variable, with no
    validation or cast in the function. A filter merely named `query` or `body` is low: check where it comes from."""
    for m in re.finditer(r"\.(?:find\w*|updateOne|updateMany|deleteOne|deleteMany|countDocuments)\(\s*(?:\{\s*\w+\s*:\s*)?([\w.]+)", code):
        arg = m.group(1)
        safe = re.search(SAFE_INPUT, code)
        if re.match(r"req(?:uest)?\.params", arg):
            continue  # route parameters are always strings: no $ operators
        if re.match(REQ, arg):
            return ("low" if safe else "high", m.group(0), m.start())
        name = arg.split(".")[0]
        if not re.fullmatch(r"query|body|filter|params|criteria|where|payload|data", name):
            continue
        src = re.search(rf"\b(?:const|let|var)\s+(?:\{{[^}}]*\b{name}\b[^}}]*\}}|{name})\s*=\s*([^;\n]+)", code)
        if src and re.search(REQ, src.group(1)):
            return ("low" if safe else "high", m.group(0), m.start())
        if src and src.group(1).lstrip().startswith("{") and not re.search(r"req\.|\.\.\.", src.group(1)):
            continue  # a filter of fixed values
        return ("low", m.group(0), m.start())
    return None


TAINT_RULES = {
    "nosql": ("security.nosql-operator-injection", "high", "Request data can change this database query",
              "A value sent by the caller goes straight into a database filter. Someone can send an operator such as {\"$ne\": null} instead of a plain value and read or change records that are not theirs.",
              "Cast each field (String(x), ObjectId(x)) or validate the input with a schema before building the filter."),
    "sql": ("security.sql-injection", "high", "Request data is pasted into a SQL query",
            "Text from the caller is placed straight into a database command. Someone can end the text early and add their own SQL, for example to log in as anyone or read every table.",
            "Use bound parameters (replacements or bind with ? or :name), never string building."),
    "regex": ("security.regex-injection", "medium", "Search text from the caller runs as a pattern",
              "Text sent by the caller is used as a search pattern. A crafted pattern can match things it should not, or make the server spin for seconds on one request.",
              "Escape the text (escapeRegExp) and cap its length."),
    "ssrf": ("security.ssrf", "high", "A caller may control where the server sends a request",
             "The server fetches an address that comes from the caller. Someone can point it at internal systems (cloud metadata, admin panels) and read the answers.",
             "Allow only approved hosts, and do not follow redirects to other hosts."),
    "eval": ("security.eval", "high", "Text from the caller runs as code",
             "The server runs text it received as a program. A caller can make the server do anything at all.",
             "Replace with JSON.parse or an explicit lookup table."),
    "shell": ("security.shell", "high", "Text from the caller reaches a shell command",
              "Part of a command-line instruction comes from the caller, so they could run their own commands on the server.",
              "Pass an argument list to execFile/spawn without a shell, and validate the input."),
    "path": ("security.path-traversal", "high", "A caller may choose which file the server reads or writes",
             "A file path comes from the caller. With ../ in it, they can reach files outside the folder you meant, such as configuration with passwords.",
             "Take only a file name (path.basename), join it to a fixed folder, and check the result stays inside it."),
    "mass": ("security.mass-assignment", "medium", "The whole request body is saved as a record",
             "Every field the caller sends is written to the database, including fields they should not set, such as role, balance or ownerId.",
             "Pick the allowed fields explicitly (or validate with a schema) before saving."),
}


def _py_host_fixed(fn, url, from_args) -> bool:
    """'http://{user}:8080/check/{id}'.format(...) or f'http://{HOST}/x/{id}': the caller only picks the end of the path."""
    import string

    parts = []
    if isinstance(url, ast.JoinedStr):
        parts = [v.value if isinstance(v, ast.Constant) else v.value for v in url.values]
    elif isinstance(url, ast.Call) and isinstance(url.func, ast.Attribute) and url.func.attr == "format" and isinstance(url.func.value, ast.Constant) and isinstance(url.func.value.value, str):
        kw = {k.arg: k.value for k in url.keywords}
        i = 0
        try:
            for lit, field, _, _ in string.Formatter().parse(url.func.value.value):
                parts.append(lit)
                if field is not None:
                    if field in kw:
                        parts.append(kw[field])
                    elif (field == "" or field.isdigit()) and len(url.args) > (int(field) if field else i):
                        parts.append(url.args[int(field) if field else i])
                        i += 1
                    else:
                        parts.append(None)
        except ValueError:
            return False
    elif isinstance(url, ast.BinOp) and isinstance(url.op, ast.Add):
        def flat(x):
            return flat(x.left) + flat(x.right) if isinstance(x, ast.BinOp) and isinstance(x.op, ast.Add) else [x.value if isinstance(x, ast.Constant) else x]
        parts = flat(url)
    else:
        return False
    prefix = ""
    for x in parts:
        if isinstance(x, str):
            prefix += x
        elif x is not None and from_args(fn, x):
            return prefix.startswith("/") or bool(re.search(r"://[^/]+/", prefix))
        else:
            prefix += "h"
    return False


def _taint_findings(n, make):
    """Findings from the request-data tracer (taint.mjs): the value is traced from the request (exact)
    or from a parameter whose name says it carries a payload (likely). Several paths into one line are one
    finding that shows the traced (exact) path first and lists the others."""
    groups: dict = {}
    for t in n.get("taint") or []:
        if t["kind"] in TAINT_RULES:
            groups.setdefault((t["kind"], t["line"]), []).append(t)
    res = []
    for (kind, line), ts in groups.items():
        ts.sort(key=lambda t: not t.get("exact"))
        t = ts[0]
        rule, level, title, plain, fix = TAINT_RULES[kind]
        exact = t.get("exact")
        steps_of = lambda t: list(dict.fromkeys([t["src"] + (("." + t["field"]) if t.get("field") and not t["path"] else ""), *t["path"]]))  # noqa: E731
        steps = steps_of(t)
        detail = f"`{t['expr']}` at line {line}. Value path: " + " → ".join(steps) + "."
        others = list(dict.fromkeys(" → ".join(steps_of(x)) for x in ts[1:]))
        if others:
            detail += " Also reached from: " + "; ".join(others[:3]) + ("…" if len(others) > 3 else "") + "."
        # code run from outside data stays serious even when the source is a payload parameter, not req.*
        if not exact and kind not in ("eval", "shell"):
            level = "medium" if level == "high" else level  # a likely regex stays medium: the text still comes from outside
        if not exact:
            detail += " The value comes from a parameter named like request data; no caller was traced."
        f = make(rule, rule.split(".")[0], level, n, title, plain, detail, fix, line=line, extra={"confidence": "exact" if exact else "likely", "path": steps, "paths": len(ts)})
        f["id"] += ":" + str(line)
        res.append(f)
    return res


def js_checks(n, code, make, in_flow=False, ctx=None):
    """Rules over one JS/TS unit. in_flow: the unit runs while serving a request (reached from an endpoint)."""
    ctx = ctx or {}
    base = n.get("codeStart") or n["line"]
    clean = strip_comments(code)
    at = lambda i: base + clean.count("\n", 0, i)  # noqa: E731
    res = _taint_findings(n, make)
    traced = {f["rule"] for f in res}
    for rule, level, pattern, title, fix in JS_CHECKS:
        m = re.search(pattern, clean)
        if not m or rule in traced:
            continue
        extra = None
        if rule == "security.regex-injection":  # a pattern built from some variable: where it comes from is unknown
            level, extra = "low", {"confidence": "name-only"}
        expr = " ".join(m.group(0).split())[:80]
        res.append(make(rule, rule.split(".")[0], level, n, title, title + ".", f"`{expr}` at line {at(m.start())}.", fix, line=at(m.start()), extra=extra))
    hit = None if "security.nosql-operator-injection" in traced else _nosql(clean)
    if hit:  # matched by the variable's name only: the tracer did not see request data reach it
        _, expr, i = hit
        res.append(
            make(
                "security.nosql-operator-injection", "security", "low", n, "Check where this query filter comes from",
                "A database filter is built from a variable named like request data. keel could not trace it to the request, so it may be safe.",
                f"`{' '.join(expr.split())}` at line {at(i)}. Matched by name only.",
                "If any part comes from the request, cast or validate it first.", line=at(i), extra={"confidence": "name-only"},
            )
        )
    if "security.eval" not in traced:
        m = re.search(r"\beval\s*\(|\bnew\s+Function\s*\(|\bset(?:Timeout|Interval)\s*\(\s*['\"`]", clean)
        if m:
            arg = _args(clean, clean.index("(", m.start()))
            res.append(
                make(
                    "security.eval", "security", "medium", n, f"`{n['name']}` runs text as code",
                    "This code takes a piece of text and runs it as a program. If that text can ever come from a user, they can make the server do anything at all.",
                    f"`{' '.join(m.group(0).split())}{arg[:50]})` at line {at(m.start())}. No request data was traced to it.",
                    "Replace with JSON.parse or an explicit lookup table.", line=at(m.start()), extra={"confidence": "likely"},
                )
            )
    if in_flow:
        for m in HTTP_CALL.finditer(clean):
            if re.search(r"[\w$]\.$", clean[max(0, m.start() - 1) : m.start()]) and not m.group(1).startswith(("axios", "http")):
                continue  # this.fetch(...), store.fetch(...): not the network call
            arg = _args(clean, m.end() - 1)
            if not re.search(r"\btimeout\b|\bsignal\s*:", arg) and not ctx.get("defaultTimeout"):
                res.append(make("reliability.no-timeout", "reliability", "medium", n, "An outside service could keep the request waiting", "An outside service could keep the request waiting.", f"`{m.group(1)}(...)` with no timeout at line {at(m.start())}.", "Set a timeout on the call, or a default on the client (axios.create({ timeout })).", line=at(m.start())))
                break
    for fl in n.get("floating") or []:
        if not isinstance(fl, dict):
            fl = {"line": n["line"], "call": "an async method"}
        res.append(
            make(
                "reliability.floating-promise", "reliability", "high", n,
                "Async work has no error handler",
                "A failure may interrupt the service.",
                f"`{fl['call']}` at line {fl['line']} is not awaited and has no .catch.",
                "Await or return it, or handle rejection explicitly.", line=fl["line"],
            )
        )
        break
    return res


WEBHOOK_PATH = re.compile(r"(^|/)(webhooks?|hooks?|callbacks?|notify|ipn)(/|$|-)", re.I)
SIGNATURE = r"signature|hmac|createHmac|timingSafeEqual|constructEvent|verify_?webhook|validate_?webhook|x-hub-signature|x-signature|svix|compare_digest"


def webhook_check(n, nodes, flow, cfg, make):
    """A public POST webhook whose code never reads a signature header or computes an HMAC."""
    if n.get("method") != "POST" or not WEBHOOK_PATH.search(n.get("path") or ""):
        return []
    extra = "|".join(re.escape(h) for h in cfg.get("webhooks", {}).get("signatureHeaders", []))
    pattern = re.compile(SIGNATURE + ("|" + extra if extra else ""), re.I)
    if any(pattern.search(g) for g in n.get("guards", [])):
        return []
    for x in flow:
        unit = nodes.get(x) or {}
        if pattern.search(unit.get("name", "")) or pattern.search(strip_comments(unit.get("code") or "", unit.get("lang"))):
            return []
    return [
        make(
            "security.webhook-signature", "security", "medium", n,
            f"Webhook {n['name']} does not verify the sender",
            "Anyone who finds this address can send fake events to it, for example a fake payment or a fake message, because the code never checks the sender's signature.",
            "No signature header read and no HMAC computed in this route's code (comments ignored).",
            "Verify the provider's signature header with an HMAC of the raw body (timingSafeEqual), and reject the request if it does not match. "
            "List custom header names under webhooks.signatureHeaders in keel.json.",
        )
    ]
