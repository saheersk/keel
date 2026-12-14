"""Cross-language links: frontend HTTP calls to backend endpoints, and tests to the code they exercise."""

from __future__ import annotations

import re
from urllib.parse import urlsplit


def segments(path: str) -> list[str]:
    path = path.split("?")[0].split("#")[0]
    return [s for s in path.strip("/").split("/") if s]


def segments_match(client: list[str], server: list[str]) -> bool:
    """Client segments ("{}" = built at runtime) against server segments ("{name}" = path parameter)."""
    if len(client) != len(server):
        return False
    for c, s in zip(client, server, strict=False):
        if s.startswith(("{", ":")) or c == "{}":
            continue
        if "{}" in c:  # partly dynamic segment, e.g. "v{}": match the literal parts
            if not re.fullmatch(".*".join(map(re.escape, c.split("{}"))), s):
                return False
            continue
        if c != s:
            return False
    return True


def has_literal(path: str) -> bool:
    """A path worth matching has at least one fixed segment besides "api"."""
    return any("{}" not in s and s != "api" for s in segments(path))


def find_endpoint(method: str, path: str, endpoints: list, ambiguous=None, runs=None) -> dict | None:
    """`runs`: endpoint id -> the code it runs. Candidates that all run the same code are one route
    mounted by several server files (I28), not a real ambiguity."""

    def choose(scored):
        top = max(score for score, _ in scored)
        best = {ep["id"]: ep for score, ep in scored if score == top}
        if len(best) == 1:
            return next(iter(best.values()))
        if runs and len({runs.get(i) for i in best}) == 1 and None not in {runs.get(i) for i in best}:
            return best[min(best, key=lambda i: ("@" in i, i))]  # the plain id, without the "@server" suffix
        if ambiguous is not None:
            ambiguous.extend(best)
        return None

    if not has_literal(path):
        return None  # nothing literal to go on (a generic client wrapper building the URL)
    segs = segments(path)
    # an endpoint mounted under several prefixes answers on each of them (alsoAt)
    routes = [(e, segments(p)) for e in endpoints if e["method"] == method for p in [e["path"], *e.get("alsoAt", [])]]
    # a base URL keel could not resolve shows up as a leading {} (this.hostServer + '/rest/x'): try without it
    cands = [segs, ["api", *segs]] + ([segs[1:], ["api", *segs[1:]]] if len(segs) > 1 and segs[0] == "{}" else [])
    if segs[:1] == ["api"] and len(segs) > 1:
        cands.append(segs[1:])
    # a client whose base URL ends in a version (baseURL: `${apiUrl}/v2`) calls "/bookings" for /v2/bookings:
    # try each version prefix the server uses, after every exact form
    if not re.fullmatch(r"v\d+", segs[0]):
        bare = segs[1:] if segs[0] == "{}" and len(segs) > 1 else segs
        for v in sorted({s[0] for _, s in routes if s and re.fullmatch(r"v\d+", s[0])}):
            cands += [[v, *bare], ["api", v, *bare]]
    for cand in cands:
        hits = [(e, s) for e, s in routes if segments_match(cand, s)]
        if hits:  # prefer the endpoint whose fixed and variable parts line up with the call's
            return choose([(sum((c == "{}") == s.startswith(("{", ":")) for c, s in zip(cand, pattern, strict=True)), e) for e, pattern in hits])
    # Fall back to a Pages Router dispatcher only after explicit method/path matching.
    generic = [e for e in endpoints if e["method"] == "ANY" and e.get("framework") == "next-pages"]
    for cand in cands:
        matches = []
        for e in generic:
            parts = segments(e["path"])
            catch = parts and parts[-1].startswith("[...")
            if catch and len(cand) >= len(parts) and segments_match(cand[: len(parts) - 1], parts[:-1]):
                matches.append((len(parts), e))
            elif segments_match(cand, parts):
                matches.append((10000 + len(parts), e))
        if matches:
            return choose(matches)
    return None


def _service_of(e: dict) -> str:
    """The service an endpoint belongs to: its repo in a combined map, else the top folder of its file."""
    if e.get("repo"):
        return str(e["repo"]).lower()
    f = (e.get("file") or "").replace("\\", "/")
    return f.split("/")[0].lower() if "/" in f else ""


def served_by(nodes: dict, edges: list) -> dict:
    """endpoint id -> the handler it runs. The same method and path running the same handler from several
    server files is one route: the plain endpoint gets `servedBy`, the list of those server files."""
    runs = {e["source"]: e["target"] for e in edges if e["kind"] == "handles" and e["source"] in nodes}
    groups: dict = {}
    for n in nodes.values():
        if n["kind"] == "endpoint" and n["id"] in runs:
            groups.setdefault((n.get("method"), n.get("path"), runs[n["id"]]), []).append(n)
    for group in groups.values():
        servers = sorted({n["server"] for n in group if n.get("server")})
        if len(group) > 1 and len(servers) > 1:
            main = min(group, key=lambda n: ("@" in n["id"], n["id"]))
            main["servedBy"] = servers
            for n in group:
                if n is not main:
                    n["sameAs"] = main["id"]
    return runs


def link_http(nodes: dict, edges: list, calls: list) -> list:
    """Add an `http` edge per frontend call; a call with no matching endpoint gets a `missing_endpoint` node.
    Returns the calls whose URL could not be worked out."""
    endpoints = [n for n in nodes.values() if n["kind"] == "endpoint"]
    frontend = any(n["kind"] in ("page", "component") for n in nodes.values())
    runs = served_by(nodes, edges)
    unresolved = []  # front-end calls whose URL keel could not work out (a generic wrapper building it at runtime)
    hosts = {"api.stripe.com": "Stripe", "api.openai.com": "OpenAI", "graph.facebook.com": "Facebook / Meta"}
    trpc_routes = [(e, segments(e["path"])) for e in endpoints if "trpc" in segments(e["path"])]
    for c in calls:
        if c.get("trpc") is not None:
            hit = trpc_endpoint(c["trpc"], trpc_routes)
            if hit:
                edges.append({"source": c["source"], "target": hit["id"], "kind": "http", "line": c["line"]})
            continue  # a tRPC call with no tRPC route mapped is not a missing endpoint: the route may live elsewhere
        url = c["path"]
        try:
            host = urlsplit(url).hostname if re.match("^https?://", url) else None
        except ValueError:
            continue
        if (host or c.get("serviceHost")) in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}:
            local = find_endpoint(c["method"], urlsplit(url).path, endpoints, runs=runs)
            if local:
                edges.append({"source": c["source"], "target": local["id"], "kind": "http", "line": c["line"]})
            continue
        if c.get("serviceHost"):  # another service, named by its host (http://catalogue:8080/...)
            h = c["serviceHost"].lower()
            mine = [e for e in endpoints if _service_of(e) == h]
            hit = find_endpoint(c["method"], url, mine, runs=runs) if mine else None
            if hit:
                edges.append({"source": c["source"], "target": hit["id"], "kind": "http", "line": c["line"]})
                continue
            target = "ext:" + h
            nodes.setdefault(target, {"id": target, "kind": "external", "name": h + " service", "group": "external", "lang": "ext"})
            edges.append({"source": c["source"], "target": target, "kind": "external", "line": c["line"]})
            continue
        service = c.get("service")
        candidates = [e for e in endpoints if e.get("repo") == c["destination"]] if c.get("destination") else endpoints
        ambiguous = []
        hit = find_endpoint(c["method"], urlsplit(url).path if host else url, candidates, ambiguous, runs)
        if host or service or (not hit and (c.get("server") or (frontend and not endpoints))):
            if hit and (c.get("destination") or (nodes[c["source"]].get("repo") and hit.get("repo") != nodes[c["source"]]["repo"])):
                edges.append({"source": c["source"], "target": hit["id"], "kind": "http", "line": c["line"]})
                continue
            name = service or hosts.get(host, host) or c["method"] + " " + url.split("?")[0]
            if not service and not host and url.startswith("{}"):
                name = "address built at runtime"  # GET {}/{}: one box for every call whose host keel cannot read
            target = "ext:" + name
            nodes.setdefault(target, {"id": target, "kind": "external", "name": name, "group": "external", "lang": "ext"})
            if service:
                nodes[target]["configKey"] = service
            elif name == "address built at runtime":
                nodes[target]["unresolved"] = True
            edges.append({"source": c["source"], "target": target, "kind": "external", "line": c["line"]})
            continue
        if not has_literal(c["path"]):
            unresolved.append({"source": c["source"], "method": c["method"], "path": c["path"], "line": c["line"]})
            continue
        if hit:
            edges.append({"source": c["source"], "target": hit["id"], "kind": "http", "line": c["line"]})
            continue
        shown = "/" + "/".join(segments(c["path"]))
        mid = f"missing:{c['method']} {shown}"
        nodes.setdefault(
            mid, {"id": mid, "name": f"{c['method']} {shown}", "kind": "missing_endpoint", "lang": "http", "method": c["method"], "path": shown, "group": "missing", "file": None}
        )
        if ambiguous:
            nodes[mid]["candidates"] = ambiguous
        edges.append({"source": c["source"], "target": mid, "kind": "http", "line": c["line"]})
    return unresolved


def trpc_endpoint(procedure: list, routes: list) -> dict | None:
    """The route a tRPC client call goes through. `procedure` is the client path (viewer.bookings.confirm).
    A route like /api/trpc/{trpc} serves every procedure; /api/trpc/bookings/{trpc} serves those under
    `bookings`. The route whose fixed parts after "trpc" all appear in the procedure, and the most of them
    (then the deepest), wins."""
    best, top = [], (-1, -1)
    for e, segs in routes:
        fixed = [s for s in segs[segs.index("trpc") + 1:] if not s.startswith(("{", ":", "["))]
        if not all(f in procedure for f in fixed):
            continue
        # more fixed parts first; then the deeper router (viewer.bookings.x goes to /trpc/bookings, not /trpc/viewer)
        score = (len(fixed), max((procedure.index(f) for f in fixed), default=-1))
        if score > top:
            best, top = [e], score
        elif score == top:
            best.append(e)
    return best[0] if len(best) == 1 else None


def link_tests(nodes: dict, edges: list, tests: list) -> None:
    """Add test nodes, with `tests` edges to the endpoints they request and the functions they call."""
    endpoints = [n for n in nodes.values() if n["kind"] == "endpoint"]
    runs = {e["source"]: e["target"] for e in edges if e["kind"] == "handles"}
    for t in tests:
        t = dict(t)
        http, calls = t.pop("http"), t.pop("calls")
        nodes[t["id"]] = t
        hit: dict = {}
        for c in http:
            ep = find_endpoint(c["method"], c["path"], endpoints, runs=runs)
            if ep and ep["id"] not in hit:
                hit[ep["id"]] = c["line"]
        t["endpointsHit"] = len(hit)
        edges += [{"source": t["id"], "target": eid, "kind": "tests", "line": line} for eid, line in hit.items()]
        edges += [{"source": t["id"], "target": c, "kind": "tests"} for c in calls]
