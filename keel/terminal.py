"""The terminal view: a compact hologram of the floors, lit where your change is, plus its breaking points.

    keel status            uncommitted changes (or the last commit, when the tree is clean)
    keel status --commit X what commit X changed (the post-commit hook uses this)
    keel status --all      the whole system, no diff
"""

from __future__ import annotations

import collections
import os
import shutil
import sys

from .graph import LAYERS

BACKEND_KINDS = ("endpoint", "handler", "function", "service", "job")
DOWNSTREAM = ("reads", "writes", "external", "enqueues")


class Style:
    """ANSI colours, off when output is not a terminal or NO_COLOR is set."""

    CODES = {"dim": "2", "bold": "1", "cyan": "38;5;51", "teal": "38;5;37", "grid": "38;5;24", "amber": "38;5;214",
             "red": "38;5;203", "green": "38;5;84", "violet": "38;5;141", "white": "97"}

    def __init__(self, enabled: bool):
        self.enabled = enabled

    def __call__(self, text: str, *names: str) -> str:
        if not self.enabled or not names:
            return text
        return "\033[" + ";".join(self.CODES[n] for n in names) + "m" + text + "\033[0m"


def use_color(stream=sys.stdout) -> bool:
    return stream.isatty() and not os.environ.get("NO_COLOR") and os.environ.get("TERM") != "dumb"


def _short(n: dict) -> str:
    name = n["name"].replace(" /api/", " /")
    return name.split(".")[-1] if n["kind"] in ("function", "handler", "service") else name


def _names(items: list, width: int) -> str:
    out, used = [], 0
    for i, n in enumerate(items):
        s = _short(n)
        if used + len(s) + 2 > width and out:
            return ", ".join(out) + f" +{len(items) - i}"
        out.append(s)
        used += len(s) + 2
    return ", ".join(out)


def _bar(units: list, state, width: int, st: Style) -> str:
    """One floor as a strip of cells; each cell is a slice of the floor's units, lit by the strongest state in it."""
    glyph = {"changed": ("█", "amber"), "added": ("█", "green"), "removed": ("█", "red"), "high": ("■", "red"),
             "impacted": ("▓", "cyan"), "medium": ("■", "amber"), "touched": ("▒", "teal"), None: ("░", "grid")}
    rank = ["removed", "added", "changed", "high", "impacted", "medium", "touched", None]
    if not units:
        return st("·" * width, "grid")
    cells = []
    for i in range(width):
        chunk = units[i * len(units) // width: max((i + 1) * len(units) // width, i * len(units) // width + 1)]
        best = min((state(n) for n in chunk), key=rank.index)
        ch, color = glyph[best]
        cells.append(st(ch, color, "dim") if best is None else st(ch, color))
    return "".join(cells)


def render(g: dict, full: bool = False, color: bool | None = None, width: int | None = None) -> str:
    st = Style(use_color() if color is None else color)
    width = width or min(shutil.get_terminal_size((100, 30)).columns, 120)
    nodes = {n["id"]: n for n in g["nodes"]}
    d = None if full else g.get("diff")
    changed = set(d["changed"]) if d else set()
    impacted = set(d["impacted"]) if d else set()
    touched = {e["target"] for e in g["edges"] if e["source"] in changed and e["kind"] in DOWNSTREAM} - changed

    def state(n):
        if d:
            if n["id"] in changed:
                return {"added": "added", "removed": "removed"}.get(n.get("change"), "changed")
            return "impacted" if n["id"] in impacted else "touched" if n["id"] in touched else None
        return n.get("worst") if n.get("worst") in ("high", "medium") else None

    meta = g["meta"]
    where = f"{d['base']} → {d['head']}" if d else "whole system"
    lines = ["", "  " + st("◢◤ keel", "cyan", "bold") + "  " + st(f"{meta['name']} · {meta.get('branch') or '-'}@{meta.get('head') or '-'} · {where}", "dim"), ""]
    label_w, bar_w = 17, max(16, min(34, width - 60))
    floors = collections.defaultdict(list)
    for n in nodes.values():
        if n["kind"] != "test":
            floors[n.get("layer", 3)].append(n)
    for i, (name, _about) in enumerate(LAYERS[:5]):
        units = sorted(floors[i], key=lambda n: (n.get("file") or "~", n.get("line") or 0, n["name"]))
        lit = [n for n in units if state(n)]
        corner = "┌" if i == 0 else "└" if i == 4 else "├"
        label = (name.upper() + " ").ljust(label_w, "·")
        if d:
            what = {"changed": 0, "impacted": 0, "touched": 0}
            for n in lit:
                s = state(n)
                what["changed" if s in ("changed", "added", "removed") else s] += 1
            summary = ", ".join(f"{v} {k}" for k, v in what.items() if v) or st("quiet", "dim")
        else:
            summary = f"{len(units)} units" + (f", {len(lit)} with issues" if lit else "")
        detail = _names(sorted(lit, key=lambda n: ["removed", "added", "changed", "high", "impacted", "medium", "touched"].index(state(n))),
                        max(10, width - label_w - bar_w - 32))
        lines.append(f"  {st(corner, 'grid')} {st(label, 'cyan')} {_bar(units, state, bar_w, st)}  {summary:<22} {st(detail, 'dim')}")
    lines.append("")
    if d and not changed:
        lines.append("  No mapped units changed. Try keel status --commit HEAD or keel status --all.")
    lines += _breaking(g, nodes, d, st) if d else _overview(g, nodes, st)
    lines += ["", "  " + st("→ full map: keel analyze . --serve" + ("" if full else "   ·   whole system: keel status --all"), "dim"), ""]
    return "\n".join(lines)


def breaking_points(g: dict, nodes: dict, d: dict) -> list[tuple[str, str, str]]:
    """(severity "break" | "warn", what, where) for a change: things likely to fail, worst first."""
    out = []
    for mid in d.get("newMissing", []):
        callers = [nodes[e["source"]] for e in g["edges"] if e["target"] == mid and e["source"] in nodes]
        where = ", ".join(f"{c.get('file')}:{c.get('line')}" for c in callers[:2])
        out.append(("break", f"the app calls {nodes[mid]['name']}, which does not exist on the server", where))
    for e in g.get("parseErrors", []):
        out.append(("break", f"file does not parse: {e['message']}", f"{e['file']}:{e['line']}"))
    has_tests = (g.get("coverage") or {}).get("tests", 0) > 0
    if has_tests:
        for nid in d["changed"]:
            n = nodes[nid]
            if n["kind"] in BACKEND_KINDS and n.get("change") != "removed" and not n.get("tests"):
                out.append(("warn", f"changed with no test: {_short(n)}", f"{n.get('file')}:{n.get('line')}"))
    by_id = {f["id"]: f for f in g.get("findings", [])}
    for fid in d.get("newFindings", []):
        f = by_id[fid]
        if f["severity"] != "low":
            out.append(("break" if f["severity"] == "high" else "warn", f"new {f['category']} issue: {f['title'].replace('`', '')}", f"{f['file']}:{f['line']}"))
    return sorted(out, key=lambda point: (point[0] != "break", point[1].startswith("changed with no test")))


def _breaking(g: dict, nodes: dict, d: dict, st: Style) -> list:
    points = breaking_points(g, nodes, d)
    lines = ["  " + st("BREAKING POINTS", "bold")]
    if not points:
        lines.append("   " + st("✓ nothing found", "green") + st("  (static check: no missing endpoints, parse errors, untested changes or new issues)", "dim"))
    for sev, what, where in points[:12]:
        mark = st("✖", "red") if sev == "break" else st("▲", "amber")
        lines.append(f"   {mark} {what}  {st(where, 'dim')}")
    if len(points) > 12:
        lines.append(st(f"   …and {len(points) - 12} more", "dim"))
    tests = sorted(nodes[x]["name"] for x in d["impacted"] if nodes[x]["kind"] == "test")
    if tests:
        shown = _names([{"name": t, "kind": "test"} for t in tests], 70)
        lines += ["", "  " + st(f"RE-RUN THESE TESTS ({len(tests)})", "bold") + "  " + st(shown, "dim")]
    return lines


def _overview(g: dict, nodes: dict, st: Style) -> list:
    lines = []
    c = g.get("coverage")
    if c:
        area, label = (c["endpoints"], "API endpoints") if c["endpoints"]["total"] else (c["backend"], "code units")
        pct = round(100 * area["covered"] / area["total"]) if area["total"] else 0
        lines.append(f"  {st('TESTS', 'bold')}  {c['tests']} tests reach {pct}% of {label}" +
                     (f"; riskiest untested: {nodes[c['untestedEndpoints'][0]['id']]['name']}" if c["untestedEndpoints"] else ""))
    fs = [f for f in g.get("findings", []) if f.get("scope") != "dev"]
    counts = collections.Counter(f["category"] for f in fs)
    if fs:
        lines.append(f"  {st('ISSUES', 'bold')} " + " · ".join(f"{k} {v}" for k, v in counts.most_common()))
        for f in fs[:5]:
            mark = st("■", "red" if f["severity"] == "high" else "amber" if f["severity"] == "medium" else "grid")
            where = f"{f['file']}:{f['line']}"
            lines.append(f"   {mark} {f['title'].replace('`', '')}  {st(where, 'dim')}")
    missing = g.get("issues", {}).get("missingEndpoints", [])
    if missing:
        lines.append(f"  {st('✖', 'red')} {len(missing)} app call(s) to endpoints that do not exist: " + ", ".join(nodes[m]["name"] for m in missing[:3]))
    return lines
