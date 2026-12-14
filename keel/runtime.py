"""Local OTLP JSON and HTTP log summaries. Do not retain payloads or raw URLs."""

import hashlib
import json
import math
import re
from collections import Counter, defaultdict


def events(path):
    data = path.read_text()
    try:
        documents = [json.loads(data)]
    except json.JSONDecodeError:
        documents = [json.loads(line) for line in data.splitlines() if line.strip()]
    for doc in documents:
        if isinstance(doc, list):
            yield from doc
        elif "resourceSpans" in doc:
            yield from spans(doc)
        else:
            yield doc


def attributes(obj):
    return {a["key"]: next(iter(a["value"].values()), None) for a in obj.get("attributes", [])}


def fingerprint(name):
    return hashlib.sha256(name.encode()).hexdigest()


def database_spans(batch):
    """Join within one export and trace, stopping at the nearest server.
    Raw SQL, parameters and collection identifiers never enter the collector.
    """
    index, attempts = {}, defaultdict(list)
    for _, span in batch:
        key = span.get("traceId"), span.get("spanId")
        if all(isinstance(v, str) and v and v.strip("0") for v in key):
            index[key] = None if key in index else span
    for (trace, _), span in index.items():
        if not span or span.get("kind") not in (3, "SPAN_KIND_CLIENT"):
            continue
        attrs = attributes(span)
        operation = attrs.get("db.operation.name", attrs.get("db.operation"))
        name = attrs.get("db.collection.name", attrs.get("db.sql.table"))
        if not isinstance(operation, str) or operation.upper() not in {"INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "SELECT"}:
            continue
        if not isinstance(name, str) or not 0 < len(name) <= 256:
            continue
        try:
            elapsed = (int(span["endTimeUnixNano"]) - int(span["startTimeUnixNano"])) / 1e6
            if not 0 <= elapsed < 1e12:
                elapsed = None
        except (TypeError, ValueError, OverflowError, KeyError):
            elapsed = None
        failed = (span.get("status") or {}).get("code") in (2, "STATUS_CODE_ERROR")
        for _ in range(64):
            parent = span.get("parentSpanId")
            if not isinstance(parent, str):
                break
            span = index.get((trace, parent))
            if not span:
                break
            if span.get("kind") in (2, "SPAN_KIND_SERVER"):
                attempts[id(span)].append((fingerprint(name), operation.upper(), elapsed, failed))
                break
    return attempts


def spans(doc):
    batch = [(attributes(resource.get("resource", {})).get("service.name"), span)
             for resource in doc["resourceSpans"] for scope in resource.get("scopeSpans", []) for span in scope.get("spans", [])]
    attempts = database_spans(batch)
    for service, span in batch:
        if span.get("kind") not in (2, "SPAN_KIND_SERVER"):
            continue
        attrs = attributes(span)
        route = attrs.get("http.route")
        yield dict(
            method=attrs.get("http.request.method", attrs.get("http.method")),
            route=route.split("?")[0] if isinstance(route, str) else None,
            service=service,
            db_attempts=tuple(attempts.get(id(span), ())),
            status=attrs.get("http.response.status_code", attrs.get("http.status_code")),
            duration_ms=(int(span["endTimeUnixNano"]) - int(span["startTimeUnixNano"])) / 1e6,
            error=span.get("status", {}).get("code") in (2, "STATUS_CODE_ERROR"),
            trace=span.get("traceId"),
            start=int(span["startTimeUnixNano"]),
        )


def canonical(path):
    return re.sub(r"\{[^}]*\}|(?<=/):\w+", "{}", path.rstrip("/"))


def summarize(g, path):
    return summarize_rows(g, events(path))


def summarize_rows(g, rows):
    traces = defaultdict(list)
    routes = defaultdict(list)
    for n in g["nodes"]:
        if n["kind"] == "endpoint" and n.get("change") != "removed":
            routes[n["method"], canonical(n["path"])].append(n)
    tables = defaultdict(list)
    for node in g["nodes"]:
        if node["kind"] == "table" and node.get("change") != "removed" and node.get("name"):
            tables[fingerprint(node["name"])].append(node["id"])
    attempts = defaultdict(Counter)
    timings = defaultdict(list)
    db_errors = Counter()
    correlations = Counter()
    samples = defaultdict(list)
    errors = defaultdict(Counter)
    skipped = 0
    for item in rows:
        try:
            route = canonical(item["route"].split("?")[0])
            candidates = routes.get((item["method"].upper(), route), [])
            if item.get("server"):
                candidates = [n for n in candidates if n.get("server") == item["server"]]
            elif len(candidates) > 1 and item.get("service"):
                candidates = [n for n in candidates if n.get("server") == item["service"]]
            duration = float(item["duration_ms"])
            start = int(item.get("start", 0))
            if not 0 <= start < 2**64:
                raise ValueError
            status = int(item.get("status") or 0)
            if len(candidates) != 1 or not math.isfinite(duration) or duration < 0 or not (100 <= status <= 599 or item.get("error")):
                raise ValueError
        except (KeyError, AttributeError, TypeError, ValueError, OverflowError):
            skipped += 1
            continue
        nid = candidates[0]["id"]
        if isinstance(item.get("trace"), str) and item["trace"]:
            traces[item["trace"]].append(dict(id=nid, ms=round(duration, 2), status=status, error=bool(item.get("error")) or status >= 400, start=start))
        samples[nid].append(duration)
        # Only OTLP processing supplies a tuple. Do not accept evidence from
        # arbitrary fields of a JSON HTTP access log.
        if isinstance(item.get("db_attempts"), tuple):
            for digest, operation, elapsed, failed in item["db_attempts"]:
                hits = tables.get(digest, ())
                table = hits[0] if len(hits) == 1 else None
                if operation != "SELECT":
                    attempts[nid][table] += 1
                if table is not None and elapsed is not None:
                    key = nid, table, operation
                    timings[key].append(elapsed)
                    db_errors[key] += failed
                    correlations[key] += failed and (status >= 400 or bool(item.get("error")))
        if status >= 400 or item.get("error"):
            errors[nid][str(status) if status >= 400 else "span error"] += 1
    results = []
    for nid, values in samples.items():
        p95 = sorted(values)[math.ceil(0.95 * len(values)) - 1]
        results.append(dict(id=nid, count=len(values), p95=round(p95, 2), errors=dict(errors[nid]), failed=sum(errors[nid].values())))
        if attempts[nid]:
            unknown = attempts[nid].pop(None, 0)
            results[-1].update(writeAttempts=dict(attempts[nid]), unresolvedWrites=unknown)
    replay = []
    successful = []
    for trace in traces.values():
        failed = any(step["error"] for step in trace)
        if failed or len(successful) < 10:
            start = min(step["start"] for step in trace)
            target = replay if failed else successful
            target.append([{**step, "start": round((step["start"] - start) / 1e6, 2)} for step in sorted(trace, key=lambda s: s["start"])[:50]])
    operations = []
    for key, durations in timings.items():
        nid, table, operation = key
        p95 = sorted(durations)[math.ceil(.95 * len(durations)) - 1]
        operations.append(dict(id=nid, table=table, operation=operation, count=len(durations),
                               p95=round(p95, 2), errors=db_errors[key], concurrentErrors=correlations[key]))
    operations.sort(key=lambda row: (-row["concurrentErrors"], -row["p95"]))
    from .business import metrics
    return dict(business=metrics(g, {"routes": results}), operations=operations, replay=replay[-20:], successful=successful, routes=sorted(results, key=lambda x: (-x["failed"], -x["p95"])), skipped=skipped)


def snapshot(g, label):
    units = [n for n in g["nodes"] if n.get("change") != "removed"]
    ids = {n["id"] for n in units}
    links = sum(e["source"] in ids and e["target"] in ids for e in g["edges"])
    layers = Counter(n.get("layer", -1) for n in units)
    return dict(
        label=label, units=len(units), links=links, issues=len(g["findings"]),
        layers=[layers[i] for i in range(len(g["meta"]["layers"]))],
        endpoints=sorted(n["name"] for n in units if n["kind"] == "endpoint"),
    )
