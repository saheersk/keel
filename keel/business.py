"""Prioritize mapped dependencies and estimate exposure only from explicit assumptions."""
from collections import defaultdict

from .graph import adjacency, reach

FLOW = {"handles", "calls", "depends", "runs", "enqueues", "reads", "writes", "external"}


def number(value, limit):
    if value is None:
        return None
    if type(value) not in (float, int) or not 0 <= value <= limit:
        raise RuntimeError(f"Business inputs must be numbers between 0 and {limit}.")
    return value


def attach(g):
    analysis = g["architecture"]
    watch = [r for r in g.get("config", {}).get("watch", []) if isinstance(r, dict) and r.get("endpoint")]
    down, _ = adjacency([e for e in g["edges"] if e["kind"] in FLOW and e.get("change") != "removed"])
    nodes = {n["id"]: n for n in g["nodes"] if n.get("change") != "removed"}
    affected = defaultdict(set)
    critical = set()
    for row, cfg in zip(analysis["journeys"], watch, strict=True):
        row.update(target=number(cfg.get("targetSuccessPct"), 100), critical=cfg.get("critical") is True,
                   unitValue=number(cfg.get("valueUSD"), 1e9), lossFraction=number(cfg.get("lossFraction"), 1))
        if row.get("id"):
            if row["critical"]:
                critical.add(row["id"])
            for key in reach(row["id"], down) | {row["id"]}:
                affected[key].add(row["id"])
    dependencies = []
    for key, users in affected.items():
        if key in nodes and nodes[key]["kind"] in {"table", "external", "job", "service", "function"}:
            dependencies.append(dict(id=key, journeys=sorted(users), critical=len(users & critical)))
    dependencies.sort(key=lambda d: (-d["critical"], -len(d["journeys"]), d["id"]))
    priorities = []
    for issue in g.get("findings", []):
        if issue.get("scope") == "dev":
            continue
        key = issue.get("cause") or issue["node"]
        users = affected.get(key, set())
        if not users:
            continue
        priorities.append(dict(id=issue["id"], node=key, critical=len(users & critical), reach=len(users), severity=issue["severity"], title=issue["title"]))
    priorities.sort(key=lambda d: (-d["critical"], {"high": 0, "medium": 1, "low": 2}.get(d["severity"], 3), -d["reach"], d["id"]))
    analysis["business"] = dict(dependencies=dependencies, priorities=priorities)


def metrics(g, runtime):
    routes = {r["id"]: r for r in runtime.get("routes", [])}
    result = []
    for row in g.get("architecture", {}).get("journeys", []):
        sample = routes.get(row.get("id"))
        success = exposure = meets = None
        if sample and sample["count"]:
            success = 100 * (sample["count"] - sample["failed"]) / sample["count"]
            if row.get("target") is not None:
                meets = success >= row["target"]
            if row.get("unitValue") is not None and row.get("lossFraction") is not None:
                exposure = round(sample["failed"] * row["unitValue"] * row["lossFraction"], 2)
        result.append(dict(name=row["name"], success=success, meets=meets, exposureUSD=exposure))
    return result


def report(g):
    data = g["architecture"]
    nodes = {n["id"]: n for n in g["nodes"]}
    runtime = g.get("runtime") or {}
    lines = ["# Engineering brief", "", "## Watched actions", ""]
    if not data["journeys"]:
        lines.append("No watched endpoints configured.")
    for row, stats in zip(data["journeys"], metrics(g, runtime), strict=True):
        title = row["name"] + (" (critical)" if row["critical"] else "")
        state = "No matched traffic" if row.get("id") else "Review route mapping"
        if stats["success"] is not None:
            state = f"{stats['success']:.3f}% request success"
            if stats["meets"] is not None:
                state += f" · target {row['target']}% " + ("met" if stats["meets"] else "missed")
        if stats["exposureUSD"] is not None:
            state += f" · estimated exposure USD {stats['exposureUSD']:,.2f}"
        lines.append(f"- {title} — {state}")
    lines += ["", "Exposure estimates use failed requests × value per request × assumed loss fraction. "
              "Retries and overlapping actions can overstate exposure. These estimates cover the supplied sample only.",
              "", "## Dependencies to verify", ""]
    for dep in data["business"]["dependencies"][:10]:
        lines.append(f"- {nodes[dep['id']]['name']} · {len(dep['journeys'])} actions, {dep['critical']} critical")
    lines += ["", "## Engineering priorities", ""]
    for issue in data["business"]["priorities"][:10]:
        lines.append(f"- {issue['severity']} · {issue['title']} · affects {issue['reach']} mapped actions")
    lines += ["", "## Engineering trend", ""]
    for point in g.get("history", []):
        lines.append(f"- {point['label']} · {point['issues']} findings across {point['units']} units")
    if not g.get("history"):
        lines.append("Supply --history with ordered refs to compare revisions.")
    return "\n".join(lines) + "\n"
