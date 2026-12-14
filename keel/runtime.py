"""Local OTLP JSON and HTTP log summaries. Do not retain payloads or raw URLs."""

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


def spans(doc):
    for resource in doc["resourceSpans"]:
        service = attributes(resource.get("resource", {})).get("service.name")
        for scope in resource.get("scopeSpans", []):
            for span in scope.get("spans", []):
                if span.get("kind") not in (2, "SPAN_KIND_SERVER"):
                    continue
                attrs = attributes(span)
                route = attrs.get("http.route")
                yield dict(
                    method=attrs.get("http.request.method", attrs.get("http.method")),
                    route=route.split("?")[0] if isinstance(route, str) else None,
                    service=service,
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
        if status >= 400 or item.get("error"):
            errors[nid][str(status) if status >= 400 else "span error"] += 1
    results = []
    for nid, values in samples.items():
        p95 = sorted(values)[math.ceil(0.95 * len(values)) - 1]
        results.append(dict(id=nid, count=len(values), p95=round(p95, 2), errors=dict(errors[nid]), failed=sum(errors[nid].values())))
    replay = []
    successful = []
    for trace in traces.values():
        failed = any(step["error"] for step in trace)
        if failed or len(successful) < 10:
            start = min(step["start"] for step in trace)
            target = replay if failed else successful
            target.append([{**step, "start": round((step["start"] - start) / 1e6, 2)} for step in sorted(trace, key=lambda s: s["start"])[:50]])
    return dict(replay=replay[-20:], successful=successful, routes=sorted(results, key=lambda x: (-x["failed"], -x["p95"])), skipped=skipped)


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
