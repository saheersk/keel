"""keel command line.

keel analyze <repo> [--base REF] [--head REF] [--coverage FILE] [--out DIR] [--report FILE] [--serve]
keel status  [repo] [--base REF | --commit REF | --all]
keel compare <reference> <other>... [--repo DIR] [--out DIR] [--serve]
keel watch <repo> [--base REF] [--out DIR] [--port N]
keel install-skill <repo> [--agent claude|codex|both] [--hook]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import __version__, baseline, branch_maps, compare, git, pipeline, report, runtime, sarif, site, skill, terminal, watch


def _analysis(args, contract=None) -> dict:
    """The map `keel analyze` writes, with everything its options attach. Served maps call it again when git moves."""
    g = pipeline.build(args.repo, args.base, args.head, args.coverage, local_paths=not args.portable, repos=args.repos)
    from .deployments import environments
    profiles = environments(args.helm_chart, args.overlay, args.deployed, args.namespace)
    if profiles or args.executive or args.architecture or args.lock_snapshot or args.schema_catalog or contract:
        from . import architecture, config
        roots, _ = pipeline.repository_roots(args.repo.resolve(), args.repos, config.load(args.repo))
        architecture.attach(g, roots, args.head, args.lock_snapshot, args.schema_catalog, base=args.base)
        if profiles:
            g["architecture"]["environments"] = profiles
    if args.audit:
        from . import packages
        packages.attach_audit(g, args.audit)
    from . import planning
    planning.attach(g, args.infra, args.calibration)
    if args.window_seconds is not None and not 0 < args.window_seconds < float("inf"):
        raise RuntimeError("--window-seconds must be finite and positive.")
    if args.telemetry:
        g["runtime"] = runtime.summarize(g, args.telemetry)
        g["runtime"]["seconds"] = args.window_seconds
    if args.history:
        g["history"] = [runtime.snapshot(pipeline.build(args.repo, head=ref, repos=args.repos), ref) for ref in args.history]
        g["history"].append(runtime.snapshot(g, args.head or "working tree"))
    return g


def cmd_analyze(args) -> None:
    if args.no_cache:
        os.environ["KEEL_NO_CACHE"] = "1"
    levels = args.fail_on or []
    severity = next((x for x in ("low", "medium", "high") if x in levels), None)
    contract = "risky" if "risky" in levels else "breaking" if "breaking" in levels else None
    if contract and not args.base:
        raise RuntimeError(f"--fail-on {contract} compares two commits: add --base REF")
    g = _analysis(args, contract)
    out = args.out or (args.repo / ".keel")
    if args.serve:
        site.stamp(g)  # the open page compares this stamp to know when the map was rebuilt
    site.write(g, out)
    md = report.render(g)
    if args.executive:
        from .business import report as executive_report
        args.executive.write_text(executive_report(g), encoding="utf-8")
    if args.report:
        args.report.write_text(md)
    if args.sarif:
        args.sarif.write_text(json.dumps(sarif.render(g), indent=1))
    if not args.quiet:
        print(md)
    print(f"\n→ open {(out / 'index.html').resolve()}")
    failing = sarif.gate(g, severity)
    if failing:
        scope = "new in this change" if g.get("diff") else "in the code"
        print(f"\nkeel: {len(failing)} finding(s) at or above {severity} {scope}:", file=sys.stderr)
        for f in failing[:20]:
            print(f"  {f['severity']:6} {f['file'] or ''}:{f.get('line') or ''}  {f['title'].replace('`', '')}", file=sys.stderr)
    from . import changes
    broken = changes.gate(g, contract) if contract else []
    if broken:
        print(f"\nkeel: {len(broken)} {'breaking or risky' if contract == 'risky' else 'breaking'} change(s) to contracts, schema or messaging:", file=sys.stderr)
        for c in broken[:20]:
            where = f"{c['file']}:{c['line'] or ''}" if c.get("file") else c["name"]
            print(f"  {c['level']:8} {where}  {c['title']} · {c['detail']}", file=sys.stderr)
    if (failing or broken) and not args.serve:
        sys.exit(1)
    if args.serve:
        follow = None
        if git.is_repo(args.repo):
            follow = site.Follow(args.repo, out, rebuild=lambda: _analysis(args, contract), watch=(args.base, args.head),
                                 fetch=not args.no_fetch, build=g["meta"]["build"])
        site.serve(out, args.port, repo=args.repo, follow=follow)


def cmd_watch(args) -> None:
    watch.run(args.repo, args.out or (args.repo / ".keel"), args.port, base=args.base, repos=args.repos, open_browser=not args.no_open, telemetry=args.telemetry, otlp_port=args.otlp_port, include_architecture=args.architecture)


def cmd_status(args) -> None:
    repo = args.repo
    if args.all:
        base = head = None
    elif args.commit:
        head = args.commit
        base = f"{args.commit}~1" if git.run(repo, "rev-parse", "--verify", "--quiet", f"{args.commit}~1") else None
    elif ref := args.base or baseline.choose(repo, sys.stdin.isatty() and sys.stdout.isatty(), args.set_base):
        if ref.startswith("-") or not git.run(repo, "rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"):
            raise RuntimeError(f"Unknown Git ref: {ref}")
        base, head = ref, None
        print(baseline.summary(repo, ref))
        if not args.base and not args.set_base and not git.run(repo, "config", "--local", "--get", "keel.base"):
            print("  Remember the comparison branch with keel status --set-base BRANCH")
    elif git.run(repo, "status", "--porcelain", "--untracked-files=no"):
        base, head = "HEAD", None  # uncommitted work
    else:
        base, head = ("HEAD~1", "HEAD") if git.run(repo, "rev-parse", "--verify", "--quiet", "HEAD~1") else (None, None)
    g = pipeline.build(repo, base, head)
    print(terminal.render(g, full=base is None, color=False if args.no_color else None))


def cmd_compare(args) -> None:
    if len(args.maps) < 2:
        raise RuntimeError("Give a reference and at least one map to compare with it, e.g. keel compare production=origin/main uat=origin/uat")
    maps = []
    for spec in args.maps:
        name, g = compare.load(spec, args.repo)
        if not args.quiet:
            print(f"  read {name}: {len(g['nodes'])} units, {len(g.get('findings', []))} findings")
        maps.append((name, g))
    if len({n for n, _ in maps}) != len(maps):
        raise RuntimeError("Give each map a distinct name, e.g. production=maps/prod uat=maps/uat")
    result = compare.compare(maps)
    ref_name, ref = maps[0]
    ref["compare"] = result
    out = args.out or Path(f"keel-compare-{ref_name}")
    site.write(ref, out)
    print(compare.render(ref_name, ref, result))
    print(f"\n→ open {(out / 'index.html').resolve()}  (Compare tab)")
    if args.serve:
        site.serve(out, args.port)


def cmd_branches(args) -> None:
    out = args.out or args.repo / ".keel"
    try:
        pairs = branch_maps.build_maps(args.repo, out, args.base, args.head)
    except ValueError as e:
        raise RuntimeError(str(e)) from None
    for p in pairs:
        print(f"  {p['base']} → {p['head']}  ({p['before']} → {p['after']})")
    print(f"\n→ open {(out / 'index.html').resolve()}  (PR map: choose a comparison)")
    if args.serve:
        site.serve(out, args.port, repo=args.repo, follow=site.Follow(args.repo, out, fetch=not args.no_fetch))


def cmd_merges(args) -> None:
    out = args.out or args.repo / ".keel"
    try:
        pairs = branch_maps.build_merges(args.repo, out, args.branch, args.last)
    except ValueError as e:
        raise RuntimeError(str(e)) from None
    for p in pairs:
        m = p["merge"]
        what = (f"#{m['pr']} " if m.get("pr") else "") + (m.get("branch") or m.get("title") or p["after"])
        print(f"  {what}  →  {m.get('into') or args.branch}   ({m['files']} files, {p['before']} → {p['after']})")
        if p.get("risk"):
            r = p["risk"]
            print(f"      {r['level']} risk" + (": " + "; ".join(r["why"]) if r["why"] else ""))
    print(f"\n→ open {(out / 'index.html').resolve()}  (PR map: pick a merge to see what it changed)")
    if args.serve:
        site.serve(out, args.port, repo=args.repo, follow=site.Follow(args.repo, out, fetch=not args.no_fetch))


def cmd_install_skill(args) -> None:
    for line in skill.install(args.repo, hook=args.hook, agent=args.agent):
        print(line)


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="keel", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--version", action="version", version=f"keel {__version__}")
    sub = ap.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("analyze", help="map a repository and write the 3D viewer, graph.json and a report")
    a.add_argument("repo", type=Path)
    a.add_argument("repos", type=Path, nargs="*", help="additional repositories to link")
    a.add_argument("--out", type=Path, help="output folder (default: <repo>/.keel)")
    a.add_argument("--base", help="git ref to compare against: shows what changed and what it affects")
    a.add_argument("--head", help="git ref to map instead of the working tree (with --base: a commit range)")
    a.add_argument("--architecture", action="store_true", help="include contracts, infrastructure, messaging and schema relationships (with --base: also what the change breaks in them)")
    a.add_argument("--helm-chart", type=Path, help="render a trusted local Helm chart offline")
    a.add_argument("--namespace", default="default", help="namespace used for Helm rendering")
    a.add_argument("--overlay", action="append", help="NAME=values.yaml, repeat to layer files")
    a.add_argument("--deployed", action="append", help="NAME=export.yaml, compare the matching rendered environment")
    a.add_argument("--lock-snapshot", type=Path, help="offline PostgreSQL blocking relationships in JSON (implies --architecture)")
    a.add_argument("--schema-catalog", type=Path, help="read-only information_schema export in JSON, compared with source tables (implies --architecture)")
    a.add_argument("--audit", type=Path, action="append", help="known vulnerabilities from osv-scanner, npm audit, yarn npm audit or pip-audit JSON (repeatable); shown as leaking pipes in Skyline")
    a.add_argument("--infra", type=Path, help="Compose or Kubernetes YAML with CPU limits")
    a.add_argument("--calibration", type=Path, help="measured load points JSON by endpoint and profile")
    a.add_argument("--telemetry", type=Path, help="local OTLP JSON or HTTP log JSONL")
    a.add_argument("--window-seconds", type=float, help="duration of the complete telemetry sample")
    a.add_argument("--history", nargs="+", help="ordered git refs for the architecture timeline")
    a.add_argument("--coverage", type=Path, help="coverage.py JSON, Istanbul JSON or LCOV, for measured line coverage")
    a.add_argument("--executive", type=Path, help="write a Markdown brief for watched business actions (implies architecture)")
    a.add_argument("--report", type=Path, help="also write the Markdown report to this file")
    a.add_argument("--no-cache", action="store_true", help="analyze from scratch; do not read or write the cache (~/.cache/keel)")
    a.add_argument("--sarif", type=Path, help="also write findings as SARIF 2.1.0 (GitHub code scanning and other CI tools)")
    a.add_argument("--fail-on", action="append", choices=["high", "medium", "low", "breaking", "risky"],
                   help="exit with code 1 when a finding at or above this severity exists (with --base: only new ones); "
                        "breaking or risky: when the change breaks a contract, schema or messaging flow (needs --base; repeatable)")
    a.add_argument("--portable", action="store_true", help="leave the absolute repo path out of the output (for sharing)")
    a.add_argument("--quiet", "-q", action="store_true", help="do not print the report")
    a.add_argument("--serve", action="store_true", help="serve the viewer locally and open it")
    a.add_argument("--port", type=int, default=7357)
    a.add_argument("--no-fetch", action="store_true", help="while serving, do not fetch from the remote (local commits and merges still update the map)")
    a.set_defaults(func=cmd_analyze)

    s = sub.add_parser("status", help="terminal view of what you are changing and its breaking points")
    s.add_argument("repo", type=Path, nargs="?", default=Path("."))
    g = s.add_mutually_exclusive_group()
    g.add_argument("--base", help="compare the working tree with this ref")
    g.add_argument("--set-base", help="save the comparison branch in this repository’s local Git config")
    g.add_argument("--commit", help="show what this commit changed")
    g.add_argument("--all", action="store_true", help="the whole system instead of a change")
    s.add_argument("--no-color", action="store_true")
    s.set_defaults(func=cmd_status)

    c = sub.add_parser(
        "compare",
        help="compare maps of the same product across branches or environments (production, uat, demo, dev)",
        description="The first map is the reference. For each of its problems, every other map says fixed or still open; "
        "problems found only in another map are listed as new there. Each map is a map folder (with graph.json), a graph.json "
        "file, or a git ref of --repo, mapped now. Name them with name=where, e.g. production=origin/main uat=origin/uat.",
    )
    c.add_argument("maps", nargs="+", help="reference first, then the maps to compare with it")
    c.add_argument("--repo", type=Path, default=Path("."), help="repository for git refs (default: current folder)")
    c.add_argument("--out", type=Path, help="output folder (default: keel-compare-<reference>)")
    c.add_argument("--quiet", "-q", action="store_true")
    c.add_argument("--serve", action="store_true")
    c.add_argument("--port", type=int, default=7357)
    c.set_defaults(func=cmd_compare)

    b = sub.add_parser(
        "branches",
        help="map several branch comparisons at once and pick one in the viewer's PR map",
        description="Maps every --base against every --head (e.g. --base main --head feature-a --head feature-b). "
        "Open the result and choose a pair under PR map. Everything stays local.",
    )
    b.add_argument("repo", type=Path, nargs="?", default=Path("."))
    b.add_argument("--base", action="append", required=True, help="branch, tag or commit to compare against (repeatable)")
    b.add_argument("--head", action="append", required=True, help="branch, tag or commit to review (repeatable)")
    b.add_argument("--out", type=Path, help="output folder (default: <repo>/.keel)")
    b.add_argument("--serve", action="store_true")
    b.add_argument("--port", type=int, default=7357)
    b.add_argument("--no-fetch", action="store_true", help="while serving, do not fetch from the remote (local commits and merges still update the map)")
    b.set_defaults(func=cmd_branches)

    mg = sub.add_parser(
        "merges",
        help="map what each recent merge into a branch brought in, and pick one in the PR map",
        description="For each of the last merges into --branch, compares the branch just before the merge with the merge itself. "
        "Open the result: PR map lists the merges; pick one to see what it changed and what that affects.",
    )
    mg.add_argument("repo", type=Path, nargs="?", default=Path("."))
    mg.add_argument("--branch", default="HEAD", help="the branch the merges went into (default: the current branch)")
    mg.add_argument("--last", type=int, default=5, help="how many recent merges to map (default 5)")
    mg.add_argument("--out", type=Path, help="output folder (default: <repo>/.keel)")
    mg.add_argument("--serve", action="store_true")
    mg.add_argument("--port", type=int, default=7357)
    mg.add_argument("--no-fetch", action="store_true", help="while serving, do not fetch from the remote (local commits and merges still update the map)")
    mg.set_defaults(func=cmd_merges)

    w = sub.add_parser("watch", help="serve the map and update it every time you save a file")
    w.add_argument("repo", type=Path, nargs="?", default=Path("."))
    w.add_argument("repos", type=Path, nargs="*", help="additional repositories to link")
    w.add_argument("--base", help="also show what changed since this git ref")
    w.add_argument("--out", type=Path, help="output folder (default: <repo>/.keel)")
    w.add_argument("--architecture", action="store_true", help="include architecture and watched business journeys")
    inputs = w.add_mutually_exclusive_group()
    inputs.add_argument("--otlp-port", type=int, help="receive OTLP HTTP JSON on loopback /v1/traces")
    inputs.add_argument("--telemetry", type=Path, help="refresh when this JSON or JSONL file changes")
    w.add_argument("--port", type=int, default=7357)
    w.add_argument("--no-open", action="store_true", help="do not open the browser")
    w.set_defaults(func=cmd_watch)

    i = sub.add_parser("install-skill", help="add the Codex or Claude Code skill and a keel.json to a repository")
    i.add_argument("repo", type=Path)
    i.add_argument("--hook", action="store_true", help="also show the terminal view after every commit (git post-commit hook)")
    i.add_argument("--agent", choices=("claude", "codex", "both"), default="claude",
                   help="install for Claude Code (default), Codex, or both")
    i.set_defaults(func=cmd_install_skill)
    return ap


def main(argv: list[str] | None = None) -> None:
    args = parser().parse_args(argv)
    try:
        args.func(args)
    except RuntimeError as e:
        sys.exit(f"keel: {e}")
