# Setting up keel (for AI coding agents)

You were asked to install keel and use it on a project. Follow these steps in order, run every check, and tell the person what you did. Do not change the target project's code: keel only reads it. The only files you may add to the target project are `keel.json`, `.claude/skills/keel/SKILL.md`, `.agents/skills/keel/SKILL.md`, a `.keel/` line in its `.gitignore`, and (only if the person asks) a git post-commit hook.

## 1. Check the tools

```bash
python3 --version   # needs 3.10 or newer
node --version      # needs 18 or newer
git --version
```

If one is missing or too old, stop and tell the person which one; do not install system packages without asking.

## 2. Install keel

From the keel folder (where this file is):

```bash
npm install          # TypeScript parser, and builds viewer/vendor.js
pip install -e .     # adds the `keel` command; inside a virtualenv if the person uses one
keel --version    # must print "keel 1.x.y"
```

If `pip install` is refused because the Python is externally managed, create a virtualenv first (`python3 -m venv .venv && . .venv/bin/activate`), or run keel as `python3 -m keel` from this folder.

Optional check that the install works: `pip install -e ".[dev]" && pytest -q` (all tests pass).

## 3. Map the target project

Ask the person for the path to their project if they have not given it. Then:

```bash
keel analyze <project> --out <project>/.keel --report <project>/.keel/REPORT.md --quiet
keel status <project> --all
```

Read `.keel/REPORT.md` and give the person a short summary: what the system is, test coverage, the most important issues. To open the viewer: `keel analyze <project> --serve` (http://localhost:7357).

## 4. Install the skill for the chosen agent

```bash
keel install-skill <project> --agent codex  # choose codex, claude or both
keel install-skill <project> --agent both --hook   # also print the terminal view after every commit (ask first)
```

## 5. Correct the map, never the code

If the map is wrong (a public endpoint flagged as missing a sign-in check, a dynamic call keel cannot see, a folder that should be left out), edit `<project>/keel.json`, not the project's code. Every key is documented at the top of `keel/config.py`. Re-run step 3 after each change.

## If something fails

- `viewer/vendor.js is missing`: run `npm install` in the keel folder.
- No screens or components on the map: Node was not found; set `KEEL_NODE=/path/to/node`.
- `not a git repository`: change impact (`--base`, `status`) needs git; plain `analyze` does not.
