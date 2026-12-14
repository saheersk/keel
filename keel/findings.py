"""Issue scanner: security, performance and readability findings over the mapped graph.

Every finding carries two explanations: `plain` (for anyone in the office: what it means and why it matters)
and `tech` (for the engineer who fixes it), plus a suggested fix. Rules are deliberately conservative:
a finding that is wrong costs trust, so each one is something a reviewer would agree is worth a look.
"""

from __future__ import annotations

import ast
import collections
import re
import textwrap
import warnings

from . import review

SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}
# how sure keel is: exact = the code certainly does this (or the value is traced from the request),
# likely = the pattern matched with partial evidence, name-only = matched by a name. Views hide name-only by default.
CONFIDENCE_ORDER = {"exact": 0, "likely": 1, "name-only": 2}
EXACT_RULES = {
    "security.hardcoded-secret", "security.tls-off", "security.unsafe-load", "security.global-model", "security.get-changes-data",
    "security.token-in-storage", "security.raw-error-response", "reliability.floating-promise", "reliability.foreach-async",
    "performance.fast-polling", "readability.long-function", "readability.many-params", "readability.deep-nesting",
    "readability.big-component", "readability.duplicate",
}
AUTH_HINT = re.compile(r"(auth|identity|current_user|ctx|require|session|token|login|permission|guard|bearer|jwt|api_?key|oauth2)", re.I)
DB_CALLS = {"execute", "get", "scalar", "scalars", "scalar_one", "scalar_one_or_none", "query", "first", "all", "one"}
NOISE_WRITES = {"audit_log", "activity", "sessions"}  # bookkeeping that reads also do
# open on purpose in almost every web app: not flagged as "missing sign-in"
IN_CODE_AUTH = re.compile(r"\b(getServerSession|getSession|getServerAuthSession|auth|currentUser|getCurrentUser|getUser|requireUser|requireAuth|getToken|verifyToken|validateSession|getUserFromSession|getAuth|withAuth|ensureSession)\s*\(")
DENY = re.compile(r"\b(401|403)\b|Unauthori[sz]ed|UNAUTHORI[SZ]ED|Forbidden|FORBIDDEN|Not authenticated|redirect\(\s*['\"`]/(login|auth|signin|sign-in)")


def _checks_sign_in(handler) -> bool:
    code = review.strip_comments(handler.get("code") or "")
    return bool(IN_CODE_AUTH.search(code) and DENY.search(code))


NEST_AUTH = re.compile(r"auth|jwt|session|login|bearer|token|api.?key|passport|clerk|firebase|cognito|supabase|permission|roles?\b|Roles\(", re.I)
DEFAULT_PUBLIC = re.compile(r"/(health|healthz|status|ping|ready|live|version|csrf|login|logout|signup|register|password|reset|forgot|verify|oauth|callback|webhooks?)(/|$)", re.I)
DEV_PATH = re.compile(r"(^|/)(scripts?|seeds?|fixtures|tools|dev|examples?|benchmarks?|migrations)(/|$)|(^|/)(dev|seed)[-_][^/]*$", re.I)
# the key word may end a longer name: accessToken, WHATSAPP_API_KEY, stripeSecret, "authToken":
TEST_FILE = re.compile(r"(^|/)(tests?|__tests__|spec|e2e|cypress|fixtures?)/|\.(test|spec|cy)\.[jt]sx?$|(^|/)test_\w+\.py$|_test\.py$")
SECRET_RE = re.compile(r"""(?i)\b([\w$]*?(?:api[_-]?key|secret|password|passwd|token|private[_-]?key))["']?\s*[:=]\s*["']([^"'\s]{12,})["']""")
SECRET_SHAPES = re.compile(r"(sk_live_[0-9a-zA-Z]{10,}|AKIA[0-9A-Z]{16}|ghp_[0-9A-Za-z]{30,}|xox[bp]-[0-9A-Za-z-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)")


def _f(rule, category, severity, node, title, plain, tech, fix, line=None, extra=None):
    return {
        "id": f"{rule}:{node['id']}",
        "rule": rule,
        "category": category,
        "severity": severity,
        "node": node["id"],
        "file": node.get("file"),
        "line": line or node.get("line"),
        "title": title,
        "plain": plain,
        "tech": tech,
        "fix": fix,
        **(extra or {}),
    }


def scan(nodes: dict, edges: list, public: set | None = None, rules: dict | None = None, custom: list | None = None, config=None) -> list:
    """rules (from keel.json): {"rule.id": "off"} or {"rule.id": {"severity": "low"}}; prefix match on category too.
    custom: team-defined checks, any category name (see _custom_rules)."""
    public = public or set()
    rules = rules or {}
    out = collections.defaultdict(list)
    for e in edges:
        out[e["source"]].append(e)
    findings = []
    # units that run while serving a request: SSRF, timeouts and eval matter most there
    in_flow = set()
    for n in nodes.values():
        if n["kind"] == "endpoint":
            in_flow |= _closure(n["id"], out, {"handles", "depends", "calls"})
    ctx = {"defaultTimeout": any(re.search(r"axios\.defaults\.timeout|axios\.create\(\s*\{[^}]*timeout", n.get("code") or "") for n in nodes.values())}
    for n in nodes.values():
        if n.get("change") == "removed" or n["kind"] == "test":
            continue
        if n["kind"] == "endpoint" and n.get("mounted") is not False:  # a route file nobody mounts serves no requests
            findings += _endpoint_rules(n, nodes, out, public, config or {}, custom or [])
        code = n.get("code") or ""
        if not code:
            continue
        if n.get("lang") == "py":
            findings += _py_rules(n, code, nodes, out)
        elif n.get("lang") == "ts":
            findings += _ts_rules(n, code) + review.js_checks(n, code, _f, n["id"] in in_flow, ctx)
        findings += _common_rules(n, code)
    findings += _duplicates(nodes)
    findings += _unmounted(nodes)
    findings += _custom_rules(nodes, custom or [])
    kept = []
    for f in findings:
        cfg = rules.get(f["rule"], rules.get(f["category"]))
        if cfg == "off" or (isinstance(cfg, dict) and cfg.get("enabled") is False):
            continue
        if isinstance(cfg, dict) and cfg.get("severity") in SEVERITY_ORDER:
            f["severity"] = cfg["severity"]
        elif DEV_PATH.search(f.get("file") or "") and f["severity"] != "low":
            f["severity"] = "low"  # dev tooling and seed scripts never run in production
            f["plain"] += " (This is in a developer tool or seed script, not the live product, so it matters less.)"
        f["scope"] = "dev" if DEV_PATH.search(f.get("file") or "") else "product"
        kept.append(f)
    findings = _group_causes(kept, nodes)
    for f in findings:
        f.setdefault("confidence", "exact" if f["rule"] in EXACT_RULES else "likely")
    findings.sort(key=lambda f: (SEVERITY_ORDER[f["severity"]] + CONFIDENCE_ORDER[f["confidence"]], SEVERITY_ORDER[f["severity"]], f["category"], f["file"] or ""))
    return findings


def _group_causes(findings: list, nodes: dict) -> list:
    """One problem in one function, reached from many endpoints, is one finding with the list of endpoints."""
    groups, out = {}, []
    for f in findings:
        cause = f.get("cause")
        if not cause:
            out.append(f)
            continue
        key = (f["rule"], cause)
        if key in groups:
            groups[key]["endpoints"].append(f["node"])
            continue
        unit = nodes.get(cause, {})
        f = dict(f, id=f"{f['rule']}:{cause}", endpoints=[f["node"]], file=unit.get("file") or f["file"], line=unit.get("line") or f["line"])
        groups[key] = f
        out.append(f)
    for f in groups.values():
        if len(f["endpoints"]) > 1:
            f["title"] += f" ({len(f['endpoints'])} endpoints)"
            f["tech"] += f" Reached from {len(f['endpoints'])} endpoints: " + ", ".join(nodes[e]["name"] for e in f["endpoints"][:5] if e in nodes) + ("…" if len(f["endpoints"]) > 5 else "") + "."
    return out


def drop_ignored(findings: list, ignore: set) -> list:
    """Remove findings a team marked as not a problem, by finding id or whole rule id."""
    return [f for f in findings if f["id"] not in ignore and f["rule"] not in ignore]


def mark(nodes: dict, findings: list) -> list:
    """Attach finding ids and the worst severity to each node; returns the findings unchanged."""
    for f in findings:
        for nid in dict.fromkeys([f["node"], *f.get("endpoints", [])]):
            n = nodes.get(nid)
            if n is None:
                continue
            n.setdefault("issues", []).append(f["id"])
            if f.get("confidence") != "name-only" and SEVERITY_ORDER[f["severity"]] < SEVERITY_ORDER.get(n.get("worst"), 9):
                n["worst"] = f["severity"]
    return findings


# ---------------------------------------------------------------- endpoints
def _closure(start, out, kinds=None):
    seen, st = set(), [start]
    while st:
        x = st.pop()
        for e in out[x]:
            if (kinds is None or e["kind"] in kinds) and e["target"] not in seen:
                seen.add(e["target"])
                st.append(e["target"])
    return seen


def _endpoint_rules(n, nodes, out, public, cfg, custom):
    res = []
    handler = next((nodes[e["target"]] for e in out[n["id"]] if e["kind"] == "handles"), None)
    if not handler:
        return res
    # what the handler runs before/inside: its dependencies and direct calls
    guards = _closure(handler["id"], out, {"depends", "calls"})
    has_auth = any(AUTH_HINT.search(nodes[g]["name"]) for g in guards if g in nodes)
    if n.get("framework") == "express":
        # only the route's own middleware counts (handlers often call helpers named like `getToken`);
        # with auth.middleware in keel.json, only those names count
        has_auth = not cfg.get("auth", {}).get("middleware") and any(review.express_auth_guard(g) for g in n.get("guards", []))
        # a local copy of the sign-in middleware, under any name, counts too
        copies = [nodes[e["target"]] for e in out[n["id"]] if e["kind"] == "depends" and e["target"] in nodes]
        via = next((hit for u in copies if (hit := review.auth_copy(u, nodes, out, cfg.get("auth", {})))), None)
        if via:
            has_auth = True
            n["authVia"] = via
    elif n.get("framework") == "nest":
        # NestJS: an auth guard by name (a ThrottlerGuard or a validation pipe is not one), or a guard whose code calls one
        has_auth = any(NEST_AUTH.search(g) and not re.search(r"optional|maybe|anonymous", g, re.I) for g in n.get("guards", []))
    else:
        has_auth = has_auth or any(AUTH_HINT.search(g) for g in n.get("guards", []))
    if not has_auth and n.get("framework") != "express" and _checks_sign_in(handler):
        # the handler checks for itself: a session or user lookup, and a 401/403 when there is none
        # (Next.js route handlers often do; the session helper may live in another workspace package)
        has_auth = True
        n["authVia"] = "inside the handler"
    has_auth = review.access(n, cfg.get("auth", {}), has_auth)
    flow = _closure(n["id"], out, {"handles", "depends", "calls", "reads", "writes"})
    writes = sorted({nodes[e["target"]]["name"] for x in flow | {handler["id"]} for e in out[x] if e["kind"] == "writes"})
    res += review.flow_checks(n, nodes, out, flow, writes, cfg, custom, _f)
    res += review.webhook_check(n, nodes, flow | {handler["id"]} | {e["target"] for e in out[n["id"]] if e["kind"] == "depends"}, cfg, _f)
    name = n["name"]
    if not has_auth and not n.get("public") and name not in public and n["path"] not in public and (n.get("framework") in ("express", "nest") or not DEFAULT_PUBLIC.search(n["path"])):
        sev = "high" if writes else "medium"
        res.append(
            _f(
                "security.no-auth-check",
                "security",
                sev,
                n,
                f"No sign-in check found on {name}",
                f"Keel could not identify a sign-in check. Verify gateway and middleware policies. "
                f"{'It changes saved data (' + ', '.join(writes[:4]) + '), so a stranger could alter records. ' if writes else 'It hands back information, so a stranger might read things meant for logged-in people. '}"
                f"Some addresses are meant to be open (the login page itself, a health check, a share link with a secret token in it). "
                f"If this is one of those, mark it as public in keel.json so it stops showing here; if not, it needs a lock on the door.",
                f"Handler `{handler['name']}` has no dependency or call matching an auth guard (a Depends(...) or call named like current_user / require_* / auth).",
                "Add the auth dependency to the route (e.g. `user = Depends(current_user)`), or list the route under `publicEndpoints` in keel.json if it is public on purpose.",
                extra={"writes": writes},
            )
        )
    if n.get("method") == "GET" and not re.search(r"(callback|oauth|webhook|verify|confirm|unsubscribe)", n["path"], re.I):
        direct = sorted({nodes[e["target"]]["name"] for e in out[handler["id"]] if e["kind"] == "writes"} - NOISE_WRITES)
        if direct:
            res.append(
                _f(
                    "security.get-changes-data",
                    "security",
                    "medium",
                    n,
                    f"{name} changes data on a simple page load",
                    f"Opening this address quietly changes saved data ({', '.join(direct)}). Web browsers, link previews in Slack or WhatsApp, "
                    f"and search crawlers all open links on their own, so records can change without anyone pressing a button. "
                    f"Changes should only happen when someone deliberately submits something.",
                    f"GET handler `{handler['name']}` writes {', '.join(direct)}. GET must be safe and idempotent; it also bypasses CSRF protection that applies to unsafe methods.",
                    "Move the write to a POST/PATCH endpoint, or make the write idempotent and harmless (e.g. a read marker) and document why.",
                )
            )
        h_code = handler.get("code") or ""
        returns_list = re.search(r"response_model\s*=\s*list\[", h_code)
        paged = re.search(r"\b(limit|page|offset|cursor|per_page|size)\b", h_code.split(")", 1)[0] + h_code[:400])
        if returns_list and not paged:
            res.append(
                _f(
                    "performance.unbounded-list",
                    "performance",
                    "low",
                    n,
                    f"{name} returns the whole list at once",
                    "This screen asks for every matching record in one go, with no 'show 50 at a time'. Today, with a small amount of data, it is instant. "
                    "As a busy account grows to thousands of items, every visit will load all of them: slower pages, bigger mobile data use, and more load on the server.",
                    f"`{handler['name']}` returns `list[...]` with no limit/offset/cursor parameter.",
                    "Add pagination (`limit` + cursor/offset) with a sensible default, and have the UI load more on scroll.",
                )
            )
    return res


# ---------------------------------------------------------------- python
def _py_rules(n, code, nodes, out):
    res = []
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            tree = ast.parse(textwrap.dedent(code), filename=n.get("file") or "source")
    except SyntaxError:
        return res
    fn = next((x for x in tree.body if isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef))), None)
    offset = (n.get("codeStart") or n.get("line") or 1) - 1
    res += review.python_checks(n, fn, offset, _f)
    # functions this one calls that read the database
    readers = {
        nodes[e["target"]]["name"].split(".")[-1] for e in out[n["id"]] if e["kind"] == "calls" and e["target"] in nodes and any(x["kind"] == "reads" for x in out[e["target"]])
    }
    seen_loop_lines = set()
    for loop in ast.walk(tree):
        # `while` loops are usually polling/retry loops, not per-item work
        if not isinstance(loop, (ast.For, ast.AsyncFor, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            continue
        body = loop.body if isinstance(loop, (ast.For, ast.AsyncFor)) else [loop.elt if hasattr(loop, "elt") else loop.value]
        for stmt in body:
            for c in ast.walk(stmt):
                if not isinstance(c, ast.Call):
                    continue
                f = c.func
                name = f.attr if isinstance(f, ast.Attribute) else f.id if isinstance(f, ast.Name) else ""
                chain = ast.unparse(f) if isinstance(f, ast.Attribute) else ""
                is_db = name in ("find_one", "insert_one", "update_one", "count_documents") or name in DB_CALLS and re.search(r"\b(db|session|conn)\b", chain)
                if (is_db or name in readers) and loop.lineno not in seen_loop_lines:
                    seen_loop_lines.add(loop.lineno)
                    res.append(
                        _f(
                            "performance.query-in-loop",
                            "performance",
                            "medium",
                            n,
                            f"`{n['name']}` asks the database once per item",
                            "Inside a loop, this code goes back to the database for every single item instead of fetching them all together. "
                            "It is like a cashier walking to the stockroom separately for each item in your basket. With ten items nobody notices; "
                            "with a few hundred the screen that depends on it slows down noticeably, and it gets worse as the business grows.",
                            f"`{name}(...)` inside a loop at line {loop.lineno + offset} (N+1 query pattern).",
                            "Fetch everything in one query before the loop (`select(...).where(X.id.in_(ids))`, a join, or `selectinload`), then look items up in a dict.",
                            line=c.lineno + offset,
                        )
                    )
                    break
    if fn:
        res += _shape_rules(n, fn, offset)
    for c in ast.walk(tree):
        if isinstance(c, ast.Call):
            f = c.func
            fname = ast.unparse(f)
            if isinstance(f, ast.Name) and f.id in ("eval", "exec"):
                res.append(
                    _f(
                        "security.eval",
                        "security",
                        "high",
                        n,
                        f"`{n['name']}` runs text as code",
                        "This code takes a piece of text and runs it as a program. If that text can ever come from a user, they can make the server do anything at all.",
                        f"`{f.id}()` at line {c.lineno + offset}.",
                        "Replace with explicit parsing (json.loads, ast.literal_eval) or a lookup table.",
                        line=c.lineno + offset,
                    )
                )
            if fname.endswith(("text", "execute")) and c.args and isinstance(c.args[0], ast.JoinedStr):
                res.append(
                    _f(
                        "security.sql-injection",
                        "security",
                        "high",
                        n,
                        f"`{n['name']}` builds a database command from text",
                        "A database command is being glued together from pieces of text. If any piece comes from a user, they can rewrite the command and read or delete data they should never touch. This is one of the most common ways companies get breached.",
                        f"f-string passed to `{fname}` at line {c.lineno + offset}.",
                        'Use bound parameters: `text("... WHERE id = :id"), {"id": x}`.',
                        line=c.lineno + offset,
                    )
                )
            if any(k.arg == "shell" and isinstance(k.value, ast.Constant) and k.value.value is True for k in c.keywords):
                res.append(
                    _f(
                        "security.shell",
                        "security",
                        "high" if review.from_args(fn, next(iter(c.args), None)) else "medium",
                        n,
                        f"`{n['name']}` runs a shell command",
                        "The server runs a command-line instruction here. If any part of it comes from user input, a user could run their own commands on the server.",
                        f"`shell=True` at line {c.lineno + offset}.",
                        "Pass an argument list without shell=True.",
                        line=c.lineno + offset,
                        extra={"confidence": "exact" if n["kind"] == "handler" and review.from_args(fn, next(iter(c.args), None)) else "likely"},
                    )
                )
            if any(k.arg == "verify" and isinstance(k.value, ast.Constant) and k.value.value is False for k in c.keywords):
                res.append(
                    _f(
                        "security.tls-off",
                        "security",
                        "high",
                        n,
                        f"`{n['name']}` turns off connection security checks",
                        "This connection skips checking it is really talking to the right server, so someone on the same network could listen in or pretend to be that server.",
                        f"`verify=False` at line {c.lineno + offset}.",
                        "Remove verify=False; configure the right CA bundle instead.",
                        line=c.lineno + offset,
                    )
                )
            if fname in ("pickle.loads", "pickle.load", "yaml.load") and not any(k.arg == "Loader" for k in c.keywords):
                res.append(
                    _f(
                        "security.unsafe-load",
                        "security",
                        "high",
                        n,
                        f"`{n['name']}` unpacks data unsafely",
                        "Data is being unpacked in a way that can run hidden instructions inside it. A crafted file or message could take over the server.",
                        f"`{fname}` at line {c.lineno + offset}.",
                        "Use json, or yaml.safe_load.",
                        line=c.lineno + offset,
                    )
                )
    return res


def _shape_rules(n, fn, offset):
    res = []
    length = getattr(fn, "end_lineno", fn.lineno) - fn.lineno + 1
    if length > 80:
        res.append(
            _f(
                "readability.long-function",
                "readability",
                "medium" if length > 140 else "low",
                n,
                f"`{n['name']}` is {length} lines long",
                f"This one piece of code does a lot of things in {length} lines. Long pieces are hard to read, so changes take longer and mistakes slip in, "
                "and it is hard to test each part on its own. It works today; it is just expensive to change safely.",
                f"{length}-line function.",
                "Split it into named steps (validate → load → change → notify), each a small function with its own test.",
            )
        )
    params = [a for a in fn.args.args + fn.args.kwonlyargs if a.arg not in ("self", "cls")]
    if len(params) > 7:
        res.append(
            _f(
                "readability.many-params",
                "readability",
                "low",
                n,
                f"`{n['name']}` takes {len(params)} inputs",
                f"This function needs {len(params)} separate inputs to work. That many is easy to mix up, and every caller has to know them all.",
                f"{len(params)} parameters.",
                "Group related inputs into a small object (dataclass / pydantic model).",
            )
        )
    depth = _nesting(fn)
    if depth >= 5:
        res.append(
            _f(
                "readability.deep-nesting",
                "readability",
                "medium",
                n,
                f"`{n['name']}` has {depth} levels of if/loop inside each other",
                "The logic here is stacked many layers deep (an 'if' inside a loop inside an 'if' and so on). It is like a sentence with five sets of brackets: "
                "people misread it, and bugs hide in the corners nobody tests.",
                f"Max nesting depth {depth}.",
                "Return early for the simple cases, and pull inner blocks out into helper functions.",
            )
        )
    return res


def _nesting(fn):
    best = 0

    def walk(node, d):
        nonlocal best
        for c in ast.iter_child_nodes(node):
            nd = d + 1 if isinstance(c, (ast.If, ast.For, ast.While, ast.With, ast.Try, ast.AsyncFor, ast.AsyncWith)) else d
            best = max(best, nd)
            walk(c, nd)

    walk(fn, 0)
    return best


# ---------------------------------------------------------------- typescript
def _ts_rules(n, code):
    res = []
    lines = code.count("\n") + 1
    if n["kind"] in ("page", "component") and lines > 220:
        res.append(
            _f(
                "readability.big-component",
                "readability",
                "medium" if lines > 400 else "low",
                n,
                f"The `{n['name']}` screen part is {lines} lines",
                f"This one screen element holds {lines} lines of code: layout, data loading and behaviour all mixed together. "
                "Small design changes mean touching a large file, which makes it slow to change and easy to break something nearby.",
                f"{lines}-line component.",
                "Split into smaller components (header, list, item, panel) and move data fetching into a hook.",
            )
        )
    for m in re.finditer(r"refetchInterval:\s*([\d_]+)", code):
        ms = int(m.group(1).replace("_", ""))
        if ms < 15000:
            res.append(
                _f(
                    "performance.fast-polling",
                    "performance",
                    "low",
                    n,
                    f"`{n['name']}` re-checks the server every {ms / 1000:g}s",
                    f"While this screen is open it asks the server for fresh data every {ms / 1000:g} seconds, even when nothing changed. "
                    "One person is fine; a hundred people leaving tabs open all day means a steady stream of wasted requests and battery drain on phones.",
                    f"`refetchInterval: {ms}`.",
                    "Poll slower (30-60s), pause when the tab is hidden (`refetchIntervalInBackground: false`), or push updates instead.",
                    line=(n.get("line") or 1) + code[: m.start()].count("\n"),
                )
            )
    if "dangerouslySetInnerHTML" in code:
        res.append(
            _f(
                "security.raw-html",
                "security",
                "high",
                n,
                f"`{n['name']}` puts raw HTML on the page",
                "This screen shows HTML exactly as it was received. If any of it came from a user, they can hide a script in it that runs in other people's browsers and acts as them.",
                "`dangerouslySetInnerHTML`.",
                "Render text, or sanitise with DOMPurify first.",
            )
        )
    if re.search(r"localStorage\.setItem\([^)]*(token|jwt|auth)", code, re.I):
        res.append(
            _f(
                "security.token-in-storage",
                "security",
                "medium",
                n,
                f"`{n['name']}` keeps the login key in browser storage",
                "The login key is saved where any script on the page can read it. If one bad script ever gets onto the site, it can copy people's logins.",
                "Auth token written to localStorage.",
                "Use an httpOnly cookie (the web app already does) or secure device storage.",
            )
        )
    return res


def _common_rules(n, code):
    res = []
    for i, line in enumerate(code.splitlines()):
        m = SECRET_RE.search(line) or SECRET_SHAPES.search(line)
        if (
            m
            and m.re is SECRET_RE
            and re.search(r"api[_-]?key$", m.group(1), re.I)
            and (m.group(2).startswith("pk_") or (m.group(2).startswith("AIza") and re.search("firebase|google.?maps", code, re.I)))
        ):
            n.setdefault("info", []).append("Public client key. Check domain restrictions.")
            continue
        if m and not re.search(r"(example|dummy|test|changeme|xxx|placeholder|environ|getenv|settings\.)", line, re.I):
            res.append(
                _f(
                    "security.hardcoded-secret",
                    "security",
                    "low" if TEST_FILE.search(n.get("file") or "") else "high",  # a fixture password for a test account
                    n,
                    f"A password or key is written into the code in `{n['name']}`",
                    "A secret (password or access key) is typed directly into the code. Everyone who can see the code (and anyone it ever leaks to) has it, "
                    "and changing it means shipping new code.",
                    "Literal secret in source.",
                    "Move it to an environment variable / secret manager and rotate the exposed value.",
                    line=(n.get("codeStart") or n.get("line") or 1) + i,
                )
            )
            break
    return res


def _duplicates(nodes):
    res = []
    by_hash = collections.defaultdict(list)
    for n in nodes.values():
        if n.get("hash") and n.get("code") and n["kind"] not in ("endpoint", "table", "test") and (n.get("code") or "").count("\n") >= 6:
            by_hash[n["hash"]].append(n)
    for group in by_hash.values():
        files = {g["file"] for g in group}
        if len(files) < 2:
            continue
        first = group[0]
        others = ", ".join(f"{g['file']}" for g in group[1:])
        res.append(
            _f(
                "readability.duplicate",
                "readability",
                "low",
                first,
                f"`{first['name']}` is copy-pasted in {len(files)} places",
                f"The same piece of code exists in {len(files)} different files ({first['file']} and {others}). "
                "When someone fixes a bug in one copy, the others keep the bug: a classic way for the web app and the phone app to drift apart.",
                f"Identical bodies (hash {first['hash']}) in {len(files)} files.",
                "Move it into one shared module both apps import (or accept the copy deliberately and note it in keel.json).",
                extra={"copies": [g["id"] for g in group]},
            )
        )
    return res


def _unmounted(nodes):
    """Route files that no file imports: their endpoints never answer a request. One finding per file."""
    by_file = collections.defaultdict(list)
    for n in nodes.values():
        if n["kind"] == "endpoint" and n.get("mounted") is False and n.get("change") != "removed":
            by_file[n.get("file")].append(n)
    res = []
    for file, eps in sorted(by_file.items(), key=lambda x: x[0] or ""):
        eps.sort(key=lambda n: n.get("line") or 0)
        names = ", ".join(e["name"] for e in eps[:4]) + (f" and {len(eps) - 4} more" if len(eps) > 4 else "")
        res.append(_f(
            "readability.route-not-mounted", "readability", "low", eps[0],
            f"{len(eps)} route{'s' if len(eps) > 1 else ''} in a file nothing mounts",
            f"No file imports {file}, so its routes ({names}) never answer a request. Either it is dead code, or the line that mounts it was lost.",
            f"{file} defines a Router, but no require/import of it was found and it does not start a server itself.",
            "Delete the file if it is unused, or mount it with app.use('/prefix', router) in the server it belongs to. "
            "If it is loaded in a way keel cannot see (a loop over a folder), list it in keel.json → entrypoints.",
            extra={"endpoints": [e["id"] for e in eps]},
        ))
    return res


def _custom_rules(nodes, custom):
    """Team rules from keel.json "customRules":
    {"id": "no-print", "category": "reliability", "severity": "medium", "pattern": "\\bprint\\(",
     "kinds": ["handler", "function"], "files": "api/", "title": "Uses print instead of the logger",
     "plain": "...for everyone...", "fix": "..."}
    `pattern` is a regex over each unit's code; `absent: true` flags units where it is missing instead."""
    res = []
    for r in custom:
        try:
            rx = re.compile(r["pattern"], re.M)
        except (KeyError, re.error):
            continue
        for n in nodes.values():
            code = n.get("code") or ""
            if not code or n["kind"] == "test" or (r.get("kinds") and n["kind"] not in r["kinds"]) or (r.get("files") and not (n.get("file") or "").startswith(r["files"])):
                continue
            m = rx.search(code)
            if bool(m) == bool(r.get("absent")):
                continue
            line = (n.get("codeStart") or n.get("line") or 1) + (code[: m.start()].count("\n") if m else 0)
            res.append(
                _f(
                    f"custom.{r.get('id', 'rule')}",
                    r.get("category", "custom"),
                    r.get("severity", "medium") if r.get("severity") in SEVERITY_ORDER else "medium",
                    n,
                    r.get("title", r.get("id", "custom rule")) + f" in `{n['name']}`",
                    r.get("plain", r.get("title", "")),
                    f"Team rule `{r.get('id')}`: " + (f"pattern `{r['pattern']}` is missing." if r.get("absent") else f"matched `{m.group(0)[:60]}`."),
                    r.get("fix", ""),
                    line=line,
                )
            )
    return res
