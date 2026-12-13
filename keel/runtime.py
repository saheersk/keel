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
            for resource in doc["resourceSpans"]:
                for scope in resource.get("scopeSpans", []):
                    for span in scope.get("spans", []):
                        if span.get("kind") not in (2, "SPAN_KIND_SERVER"):
                            continue
                        attrs = {a["key"]: next(iter(a["value"].values()), None) for a in span.get("attributes", [])}
                        yield dict(method=attrs.get("http.request.method", attrs.get("http.method")),
                                   route=attrs.get("http.route"), status=attrs.get("http.response.status_code", attrs.get("http.status_code")),
                                   duration_ms=(int(span["endTimeUnixNano"]) - int(span["startTimeUnixNano"])) / 1e6,
                                   error=span.get("status", {}).get("code") in (2, "STATUS_CODE_ERROR"))
        else:
            yield doc


def canonical(path):
    return re.sub(r"\{[^}]*\}|(?<=/):\w+", "{}", path.rstrip("/"))


def summarize(g, path):
    routes = defaultdict(list)
    for n in g["nodes"]:
        if n["kind"] == "endpoint" and n.get("change") != "removed":
            routes[n["method"], canonical(n["path"])].append(n)
    samples = defaultdict(list)
    errors = defaultdict(Counter)
    skipped = 0
    for item in events(path):
        try:
            route = canonical(item["route"].split("?")[0])
            candidates = routes.get((item["method"].upper(), route), [])
            if item.get("server"):
                candidates = [n for n in candidates if n.get("server") == item["server"]]
            duration = float(item["duration_ms"])
            status = int(item.get("status") or 0)
            if len(candidates) != 1 or not math.isfinite(duration) or duration < 0 or not (100 <= status <= 599 or item.get("error")):
                raise ValueError
        except (KeyError, AttributeError, TypeError, ValueError):
            skipped += 1
            continue
        nid = candidates[0]["id"]
        samples[nid].append(duration)
        if status >= 400 or item.get("error"):
            errors[nid][str(status) if status >= 400 else "span error"] += 1
    results = []
    for nid, values in samples.items():
        p95 = sorted(values)[math.ceil(.95 * len(values)) - 1]
        results.append(dict(id=nid, count=len(values), p95=round(p95, 2), errors=dict(errors[nid]), failed=sum(errors[nid].values())))
    return dict(routes=sorted(results, key=lambda x: (-x["failed"], -x["p95"])), skipped=skipped)


def snapshot(g, label):
    units = [n for n in g["nodes"] if n.get("change") != "removed"]
    return dict(label=label, units=len(units), links=len(g["edges"]), issues=len(g["findings"]),
                endpoints=sorted(n["name"] for n in units if n["kind"] == "endpoint"))
