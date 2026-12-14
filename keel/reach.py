"""Why an endpoint has no front-end caller: one reason per endpoint, and a summary of the link rate.

A low link rate mixes things keel cannot know (an endpoint called by a mobile app in another repo, by a
webhook, or by nobody) with gaps keel can close (a URL it could not work out). This sorts them apart."""

from __future__ import annotations

import re

from .linking import segments, segments_match

SYSTEM = re.compile(r"/(webhooks?|hooks|callback|callbacks|cron|jobs?|health|healthz|status|ping|ready|live|metrics|oauth|sso|saml|stripe|paypal|slack|github|twilio|internal|admin/tasks|_next|well-known)(/|$)", re.I)

REASONS = {
    "trpc": "A tRPC route no client call in this map goes through (keel reads trpc.x.y.useQuery() style calls)",
    "tests-only": "Only tests call it",
    "system": "Called by outside systems (webhooks, OAuth callbacks, cron, health checks)",
    "method": "The front end calls this address with a different method",
    "ambiguous": "A front-end call matches it and another route that runs different code",
    "server": "Called by server code or another service, not a screen",
    "no-frontend": "No front end in this map",
    "unknown": "No caller found: unused, or called from outside this map (a mobile app, another repo)",
}


def breakdown(nodes: dict, edges: list, unresolved: list | None = None) -> dict:
    """Set `noCaller` on each endpoint without a caller and return {"endpoints", "linked", "reasons", "unresolvedCalls"}."""
    live = [n for n in nodes.values() if n.get("change") != "removed"]
    endpoints = [n for n in live if n["kind"] == "endpoint"]
    incoming: dict = {}
    for e in edges:
        incoming.setdefault(e["target"], []).append(e)
    frontend = any(n["kind"] in ("page", "component") for n in live)
    missing = [n for n in live if n["kind"] == "missing_endpoint"]
    ambiguous = {c for m in missing for c in m.get("candidates", [])}
    reasons: dict = {k: [] for k in REASONS}
    linked = 0
    for ep in endpoints:
        ep.pop("noCaller", None)
        ins = incoming.get(ep["id"], [])
        http = [e for e in ins if e["kind"] == "http"]
        if any(not nodes.get(e["source"], {}).get("servers") for e in http):
            linked += 1
            continue
        segs = segments(ep.get("path") or "")
        if http:
            reason = "server"
        elif ep.get("sameAs"):
            continue  # a second mount of a linked route: counted once, on the main endpoint
        elif "/trpc/" in (ep.get("path") or ""):
            reason = "trpc"
        elif ep["id"] in ambiguous:
            reason = "ambiguous"
        elif any(m.get("method") != ep.get("method") and segments_match(segments(m.get("path") or ""), segs) for m in missing):
            reason = "method"
        elif SYSTEM.search(ep.get("path") or ""):
            reason = "system"
        elif any(e["kind"] == "tests" for e in ins):
            reason = "tests-only"
        elif not frontend:
            reason = "no-frontend"
        else:
            reason = "unknown"
        ep["noCaller"] = reason
        reasons[reason].append(ep["id"])
    counted = linked + sum(len(v) for v in reasons.values())
    return {
        "endpoints": counted,
        "linked": linked,
        "reasons": {k: {"label": REASONS[k], "count": len(v), "examples": sorted(v)[:25]} for k, v in reasons.items() if v},
        "unresolvedCalls": len(unresolved or []),
        "unresolvedExamples": [f"{c['method']} {c['path']}" for c in (unresolved or [])[:15]],
    }
