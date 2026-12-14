"""The running system around the code: gateways in front of servers, named outside services, and the
infrastructure parts (load balancer, proxy, cache, database) the team describes in keel.json → infra."""

from __future__ import annotations

import re

# words that say nothing about which service a name points at
_NOISE = {"api", "app", "server", "service", "svc", "srv", "http", "https", "localhost", "url", "uri", "host", "base", "proxy",
          "process", "env", "config", "index", "main", "js", "ts", "mjs", "cjs", "src", "v1", "v2", "routes", "router", "www"}


def tokens(text: str) -> set[str]:
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", text or "")
    return {w for w in re.split(r"[^a-z0-9]+", text.lower()) if len(w) > 1 and w not in _NOISE and not w.isdigit()}


def _servers(nodes: dict) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for n in nodes.values():
        if n["kind"] == "endpoint" and n.get("server") and n.get("mounted") is not False:
            out.setdefault(n["server"], []).append(n.get("path") or "")
    return out


def gateways(proxies: list, nodes: dict, ports: dict, cfg: dict) -> list:
    """Group proxy mounts by the server they run in, and work out which server each path prefix goes to:
    keel.json → gateway.routes first, then a server whose endpoints sit under the prefix, then the port in the
    target, then a server whose file name shares a word with the prefix or the target."""
    servers = _servers(nodes)
    for p in proxies:
        servers.setdefault(p["server"], [])
    named = (cfg.get("gateway") or {}).get("routes") or {}
    by_port = {v: k for k, v in ports.items()}
    out: dict[str, dict] = {}
    for p in proxies:
        others = [s for s in servers if s != p["server"]]
        to, how = None, None
        explicit = named.get(p["prefix"])
        if explicit:
            to = next((s for s in others if s == explicit or s.endswith("/" + explicit) or s.split("/")[-1] == explicit), explicit)
            how = "keel.json"
        if not to:
            under = [s for s in others if any(path == p["prefix"] or path.startswith(p["prefix"].rstrip("/") + "/") for path in servers[s])]
            if len(under) == 1:
                to, how = under[0], "paths"
        if not to:
            port = re.search(r":(\d{2,5})\b", p.get("target") or "")
            if port and by_port.get(int(port.group(1))) in others:
                to, how = by_port[int(port.group(1))], "port"
        if not to:
            want = tokens(p["prefix"]) | tokens(p.get("target") or "")
            scored = sorted(((len(want & tokens(s.rsplit("/", 1)[-1])), s) for s in others), reverse=True)
            if scored and scored[0][0] and (len(scored) == 1 or scored[1][0] < scored[0][0]):
                to, how = scored[0][1], "name"
        g = out.setdefault(p["server"], {"server": p["server"], "routes": []})
        g["routes"].append({"prefix": p["prefix"], "to": to, "how": how, "target": p.get("target") or "", "line": p.get("line")})
    return list(out.values())


def externals(nodes: dict, cfg: dict) -> None:
    """keel.json → externals: {"AI_URL": {"name": "AI service", "internal": true}}. Internal ones are the team's own
    services, drawn as servers in the System view, not as outside companies."""
    named = cfg.get("externals") or {}
    for n in nodes.values():
        if n["kind"] != "external":
            continue
        key = n.get("configKey") or n["id"].removeprefix("ext:")
        spec = named.get(key)
        if isinstance(spec, str):
            spec = {"name": spec}
        if isinstance(spec, dict):
            if spec.get("name"):
                n["name"] = str(spec["name"])[:80]
            if spec.get("internal"):
                n["internal"] = True


_KINDS = {
    "loadBalancer": ("kind", "targets"),
    "proxy": ("kind", "timeoutMs", "server"),
    "cache": ("kind", "maxClients", "nodes"),
    "database": ("kind", "replicas", "poolPerProcess", "maxConnections"),
}


def infra(cfg: dict, found: dict | None = None) -> dict:
    """The parts around the app servers, from keel.json → infra over what an --infra file showed. Numbers only,
    never hosts, passwords or connection strings."""
    out: dict = {}
    for part, keys in _KINDS.items():
        spec = {**((found or {}).get(part) or {}), **((cfg.get("infra") or {}).get(part) or {})}
        clean = {}
        for k in keys:
            v = spec.get(k)
            if k in ("kind", "server") and isinstance(v, str) and re.fullmatch(r"[\w .:/-]{1,60}", v):
                clean[k] = v
            elif k not in ("kind", "server") and isinstance(v, (int, float)) and not isinstance(v, bool) and 0 < v < 1e7:
                clean[k] = v
        if spec and (clean or spec.get("present")):
            clean.setdefault("kind", part)
            clean["source"] = "keel.json" if (cfg.get("infra") or {}).get(part) else "infra file"
            out[part] = clean
    return out
