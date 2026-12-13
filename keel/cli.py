"""keel command line.

keel analyze <repo> [--base REF] [--head REF] [--coverage FILE] [--out DIR] [--report FILE] [--serve]
keel status  [repo] [--base REF | --commit REF | --all]
keel install-skill <repo> [--hook]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import __version__, baseline, git, pipeline, report, site, skill, terminal


def cmd_analyze(args) -> None:
    g = pipeline.build(args.repo, args.base, args.head, args.coverage, local_paths=not args.portable, repos=args.repos)
    out = args.out or (args.repo / ".keel")
    site.write(g, out)
    md = report.render(g)
    if args.report:
        args.report.write_text(md)
    if not args.quiet:
        print(md)
    print(f"\n→ open {(out / 'index.html').resolve()}")
    if args.serve:
        site.serve(out, args.port)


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


def cmd_install_skill(args) -> None:
    for line in skill.install(args.repo, hook=args.hook):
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
    a.add_argument("--coverage", type=Path, help="coverage.py JSON, Istanbul JSON or LCOV, for measured line coverage")
    a.add_argument("--report", type=Path, help="also write the Markdown report to this file")
    a.add_argument("--portable", action="store_true", help="leave the absolute repo path out of the output (for sharing)")
    a.add_argument("--quiet", "-q", action="store_true", help="do not print the report")
    a.add_argument("--serve", action="store_true", help="serve the viewer locally and open it")
    a.add_argument("--port", type=int, default=7357)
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

    i = sub.add_parser("install-skill", help="add the Claude Code skill and a keel.json to a repository")
    i.add_argument("repo", type=Path)
    i.add_argument("--hook", action="store_true", help="also show the terminal view after every commit (git post-commit hook)")
    i.set_defaults(func=cmd_install_skill)
    return ap


def main(argv: list[str] | None = None) -> None:
    args = parser().parse_args(argv)
    try:
        args.func(args)
    except RuntimeError as e:
        sys.exit(f"keel: {e}")
