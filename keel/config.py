"""keel.json: the corrections and preferences a team keeps next to its code.

The map is computed from source, so it can be wrong about dynamic calls or framework tricks. People (or
Claude) fix the map here, never by changing code. Keys, all optional:

    publicEndpoints  ["POST /api/auth/login"]            open on purpose: no "missing sign-in check" finding
    ignore           ["<finding id>" | "<rule id>"]      findings that are not real problems
    entrypoints      ["<node id>"]                       used from outside (CLI, cron, webhook): not dead code
    edges            {"add": [{source, target, kind}], "remove": [{source, target}]}
    exclude          ["scripts/"]                        path prefixes left off the map
    rules            {"<rule id>": "off" | {"severity": "low"}}
    customRules      [{id, category, severity, pattern, absent?, kinds?, files?, title, plain, fix}]
    notes            {"<node id>": "text shown on the unit"}
    watch            [{"name": "Checkout", "endpoint": "POST /api/orders"}]   flows the team cares about most
    ui               {"defaultTab": "issues", "defaultView": "3d", "hideTabs": ["people"], "tabOrder": ["brief", "issues"]}
    capacity         {"profiles": {"prod": {"cores": 8, "workers": 4, "threads": 40, "dbPool": 20, "dbMs": 1.5,
                      "externalMs": 250, "itemsPerList": 50, "timeoutMs": 30000, "server": "api.server.js"}},
                      "default": "prod"}   server sizes; "server" sizes one server file; "default" is the size the rest use
    gateway          {"routes": {"/api/dashboard": "dashboard.server.js"}, "proxyCalls": ["createServiceProxy"]}
    externals        {"AI_URL": {"name": "AI service", "internal": true}}   names (and own services) for config-key calls
    infra            {"loadBalancer": {"kind", "targets"}, "proxy": {"kind", "timeoutMs"}, "cache": {"kind", "maxClients", "nodes"},
                      "database": {"kind", "replicas", "poolPerProcess", "maxConnections"}}   what runs around the servers
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

FILENAME = "keel.json"
STARTER = {
    "publicEndpoints": [], "ignore": [], "entrypoints": [], "exclude": [], "rules": {}, "customRules": [],
    "notes": {}, "watch": [], "ui": {"defaultTab": "brief"},
}


def load(repo: Path) -> dict:
    path = repo / FILENAME
    if not path.exists():
        return {}
    try:
        cfg = json.loads(path.read_text())
    except json.JSONDecodeError as e:
        print(f"keel: {path} is not valid JSON ({e}); ignoring it", file=sys.stderr)
        return {}
    return cfg if isinstance(cfg, dict) else {}


def apply(cur: dict, cfg: dict) -> None:
    """Apply structural corrections (exclude, edges, notes, entrypoints) to an analysis in place."""
    nodes = cur["nodes"]
    for prefix in cfg.get("exclude", []):
        for nid in [k for k, n in nodes.items() if (n.get("file") or "").startswith(prefix)]:
            del nodes[nid]
    removed = {(e["source"], e["target"]) for e in cfg.get("edges", {}).get("remove", [])}
    cur["edges"] = [e for e in cur["edges"] if (e["source"], e["target"]) not in removed and e["source"] in nodes and e["target"] in nodes]
    called = {e["target"] for e in cur["edges"]}
    for nid in [k for k, n in nodes.items() if n["kind"] == "missing_endpoint" and k not in called]:
        del nodes[nid]  # only excluded code called it
    for e in cfg.get("edges", {}).get("add", []):
        if e.get("source") in nodes and e.get("target") in nodes:
            cur["edges"].append({"kind": "calls", **e, "manual": True})
    for nid, note in cfg.get("notes", {}).items():
        if nid in nodes:
            nodes[nid]["note"] = note
    for nid in cfg.get("entrypoints", []):
        if nid in nodes:
            nodes[nid]["referenced"] = True
