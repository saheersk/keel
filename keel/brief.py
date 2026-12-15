"""Plain-English briefing for anyone in the office: one short section per part of the system.

Each section is {key, title, tone, summary, points}: a one-line answer, then a few short bullet points.
Tone is "good", "info", "warn" or "bad" and only sets the colour.
"""

from __future__ import annotations

import collections

SEV = {"high": 0, "medium": 1, "low": 2}
CATEGORIES = (
    ("security", "Security", "who could reach data or actions they should not"),
    ("performance", "Speed and cost", "what gets slow or expensive as usage grows"),
    ("readability", "Ease of change", "code that is hard to read, so changes there are slower and riskier"),
)


def _n(x: int, one: str, many: str | None = None) -> str:
    return f"{x} {one if x == 1 else (many or one + 's')}"


def _pct(a: dict) -> int:
    return round(100 * a["covered"] / a["total"]) if a["total"] else 0


def _short(name: str) -> str:
    return name.strip().replace(" /api/", " /") or "unnamed endpoint"


def _sentences(text: str, n: int = 2) -> str:
    parts = text.split(". ")
    return ". ".join(parts[:n]) + ("." if len(parts) > n and not parts[n - 1].endswith(".") else "")


def _section(key, title, tone, summary, points, **extra) -> dict:
    return {"key": key, "title": title, "tone": tone, "summary": summary, "points": [p for p in points if p], **extra}


def build(g: dict) -> list:
    nodes = g["nodes"]
    by_id = {n["id"]: n for n in nodes}
    by = collections.defaultdict(list)
    for n in nodes:
        if n.get("change") != "removed":
            by[n["kind"]].append(n)
    sections = [_overview(g, by)]
    if by["endpoint"] or by["page"]:
        sections.append(_flows(g, by_id))
    if g.get("coverage"):
        sections.append(_tests(g["coverage"], by_id))
    sections += _issues(g.get("findings", []), by_id)
    people = _people(nodes)
    if people:
        sections.append(people)
    if g.get("diff"):
        sections.insert(0, _change(g["diff"], nodes))
    return sections


def _overview(g, by) -> dict:
    apps = sorted({n.get("app") for n in by["page"] if (n.get("app") or "").strip()})
    server = len(by["handler"]) + len(by["function"]) + len(by["service"])
    if g.get("notices"):  # part of the code could not be read: "API only" or "a library" would be wrong
        return _section("overview", "Partial map", "warn", "Part of this repository could not be read.", g["notices"])
    if by["endpoint"] and not by["page"]:
        return _section("overview", "API only", "info", "API only (no screens in this repo).", [f"{len(by['endpoint'])} endpoints and {len(by['table'])} tables or collections."])
    if by["page"] and not by["endpoint"]:
        return _section("overview", "Front end only", "info", "Front end only. Network calls go to APIs outside this repo.", [f"{len(by['page'])} screens."])
    if not by["page"] and not by["endpoint"]:  # a library, CLI or worker: no screens and no API
        if any(x["reason"] == "unsupported language" for x in g.get("skippedFiles", [])):
            return _section(
                "overview", "Partial map", "warn", "No supported screens or API routes found.", ["Some source languages were skipped. See the file list in graph.json."]
            )
        return _section(
            "overview",
            "What this system is",
            "info",
            f"{g['meta']['name']} is a library or tool: no screens and no web API, just code that other code runs.",
            [
                f"**Code:** {_n(server, 'function')} across {_n(len({n.get('file') for n in by['function'] + by['handler'] + by['service']}), 'file')}.",
                f"**Storage:** {_n(len(by['table']), 'database table')}." if by["table"] else "",
                f"**Outside services:** {', '.join(sorted(n['name'] for n in by['external']))}." if by["external"] else "",
            ],
        )
    return _section(
        "overview",
        "What this system is",
        "info",
        f"{g['meta']['name']} connects {_n(len(apps) or 1, 'app')} to {_n(len(by['endpoint']), 'endpoint')}.",
        [
            f"**Apps:** {', '.join(apps) or 'one front end'}, with {_n(len(by['page']), 'screen')} built from {_n(len(by['component']), 'building block')}.",
            f"**Front doors:** {_n(len(by['endpoint']), 'API endpoint')}. Every save or fetch in the apps goes through one of them.",
            f"**Back office:** {_n(server, 'piece')} of server code that check permissions and apply the business rules.",
            f"**Storage:** {_n(len(by['table']), 'database table')}." if by["table"] else "",
            f"**Background work:** {_n(len(by['job']), 'job')} run later, so people do not wait for slow tasks." if by["job"] else "",
            f"**Outside services:** {', '.join(sorted(n['name'] for n in by['external']))}." if by["external"] else "",
        ],
    )


def _flows(g, by_id) -> dict:
    edges = g["edges"]
    http_in = collections.Counter(e["target"] for e in edges if e["kind"] == "http")
    writes = collections.Counter(e["target"].removeprefix("table:") for e in edges if e["kind"] == "writes")
    reads = collections.Counter(e["target"].removeprefix("table:") for e in edges if e["kind"] == "reads")
    return _section(
        "flows",
        "How information moves",
        "info",
        "The map is a building: each floor hands work to the one below.",
        [
            "**1 Screens:** what people see and click." if any(n["kind"] == "page" for n in by_id.values()) else "",
            "**2 App logic:** prepares the request inside the app." if any(n["kind"] == "page" for n in by_id.values()) else "",
            "**3 API:** the server's front doors." if any(n["kind"] == "endpoint" for n in by_id.values()) else "",
            "**4 Server logic:** checks, rules, and slow work handed to background jobs." if any(n["kind"] == "endpoint" for n in by_id.values()) else "",
            "**5 Data & outside:** database tables and outside companies.",
            ("**Busiest front doors:** " + ", ".join(f"`{_short(by_id[e]['name'])}`" for e, _ in http_in.most_common(3))) if http_in else "",
            ("**Most-changed tables:** " + ", ".join(f"`{t}`" for t, _ in writes.most_common(3))) if writes else "",
            ("**Most-read tables:** " + ", ".join(f"`{t}`" for t, _ in reads.most_common(3))) if reads else "",
        ],
    )


def _tests(cov, by_id) -> dict:
    ep, be, fe = cov["endpoints"], cov["backend"], cov["frontend"]
    tone = "good" if _pct(ep) >= 85 else "warn" if _pct(ep) >= 60 else "bad"
    risky = cov["untestedEndpoints"][:3]
    if not ep["total"]:
        tone = "good" if _pct(be) >= 85 else "warn" if _pct(be) >= 60 else "bad"
        return _section(
            "tests",
            "How well tests protect it",
            tone,
            f"{_n(cov['tests'], 'automated test')} reach about {_pct(be)}% of the code.",
            [
                f"**Untested functions:** {len(cov.get('untestedFunctions', []))}." if cov.get("untestedFunctions") else "",
            ],
        )
    return _section(
        "tests",
        "How well tests protect it",
        tone,
        f"{_n(cov['tests'], 'automated test')} reach {_pct(ep)}% of the front doors.",
        [
            f"**API endpoints tested:** {ep['covered']} of {ep['total']}.",
            f"**Server code reached:** about {_pct(be)}%.",
            "**Screens:** no tests, so a broken button is only noticed by a person." if not cov["frontendTests"] and fe["total"] else "",
            (
                "**Riskiest untested:** "
                + ", ".join(f"`{_short(by_id[r['id']]['name'])}`" for r in risky)
                + ". They change saved data or call outside services, and nothing checks them."
            )
            if risky
            else "**Every endpoint** is reached by at least one test.",
        ],
    )


def _issues(findings, by_id) -> list:
    out = []
    for cat, title, what in CATEGORIES:
        items = [x for x in findings if x["category"] == cat]
        live = sorted(
            (x for x in items if x.get("scope") != "dev"), key=lambda x: (SEV[x["severity"]], 0 if by_id.get(x["node"], {}).get("kind") in ("endpoint", "handler") else 1)
        )
        hi = [x for x in live if x["severity"] == "high"]
        med = [x for x in live if x["severity"] == "medium"]
        if not live:
            out.append(
                _section(
                    cat,
                    title,
                    "good",
                    f"Nothing to flag: we checked {what}.",
                    [f"{_n(len(items), 'minor note')} in developer-only scripts." if items else ""],
                    count=len(items),
                    high=0,
                )
            )
            continue
        top = live[0]
        out.append(
            _section(
                cat,
                title,
                "bad" if hi else "warn" if med else "info",
                f"{_n(len(live), 'thing')} to look at" + (f", {len(hi)} serious." if hi else "."),
                [
                    f"**Most important:** {top['title']}.",
                    f"**Why it matters:** {_sentences(top['plain'])}",
                    ("**Also:** " + "; ".join(x["title"] for x in live[1:3]) + ".") if len(live) > 1 else "",
                ],
                count=len(items),
                high=len(hi),
            )
        )
    for cat in sorted({x["category"] for x in findings} - {c for c, _, _ in CATEGORIES}):  # team-defined categories
        live = [x for x in findings if x["category"] == cat and x.get("scope") != "dev"]
        if live:
            out.append(
                _section(
                    cat,
                    cat.replace("-", " ").title(),
                    "warn" if any(x["severity"] != "low" for x in live) else "info",
                    f"Your team's own checks found {_n(len(live), 'place')}.",
                    [f"**First:** {live[0]['title']}.", _sentences(live[0]["plain"])],
                    count=len(live),
                )
            )
    return out


def _people(nodes) -> dict | None:
    owners = collections.Counter(o["name"] for n in nodes for o in (n.get("owners") or [])[:1] if o.get("name", "").strip())
    if not owners:
        return None
    solo = sum(1 for n in nodes if n.get("owners") and len(n["owners"]) == 1)
    if len(owners) == 1:
        return _section(
            "people",
            "Who knows what",
            "warn",
            "One person has written almost all of it.",
            [
                f"**{owners.most_common(1)[0][0]}** holds all of the knowledge.",
                "**Before the team grows:** pair on the busiest areas and write down how the key flows work.",
            ],
        )
    return _section(
        "people",
        "Who knows what",
        "info",
        f"{len(owners)} people have worked on this code.",
        [
            f"**Single-owner parts:** {solo}. If that person is away, nobody else has touched them.",
            "**Top contributors:** " + ", ".join(name for name, _ in owners.most_common(3)) + ".",
        ],
    )


def _change(d, nodes) -> dict:
    changed = set(d["changed"])
    ch = [n for n in nodes if n["id"] in changed]
    eps = [n for n in nodes if n["kind"] == "endpoint" and (n.get("impacted") or n.get("change"))]
    pages = [n for n in nodes if n["kind"] == "page" and (n.get("impacted") or n.get("change"))]
    radius = d.get("radius", {})
    widest = max(ch, key=lambda c: radius.get(c["id"], {}).get("endpoints", 0), default=None)
    reach = radius.get(widest["id"], {}).get("endpoints", 0) if widest else 0
    return _section(
        "change",
        f"What this change touches ({d['base']} → {d.get('head') or 'working tree'})",
        "warn" if len(eps) > 10 else "info",
        f"{_n(len(ch), 'piece')} of code changed, reaching {_n(len(eps), 'endpoint')} and {_n(len(pages), 'screen')}.",
        [
            f"**Widest reach:** `{widest['name']}`, which {reach} endpoints rely on. Test it most carefully." if reach else "",
            f"**New problems:** {len(d.get('newFindings', []))}." if d.get("newFindings") else "",
            f"**Calls to endpoints that no longer exist:** {len(d['newMissing'])}." if d.get("newMissing") else "",
        ],
    )
