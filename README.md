# keel

[Keel 2.0 guide](docs/operations.md) · Live traces, team actions and load calibration.

A holographic map of how your codebase actually flows: **screens → app logic → API → server logic → data & outside services**.

Click a screen or endpoint to follow the calls Keel can infer from its source. See what a change touches before you merge it, which flows no test covers, roughly where each endpoint breaks under load, and where the security, performance and readability problems are, each explained in plain English anyone in the company can follow.

```bash
keel analyze path/to/repo --serve          # map it and open the viewer
keel analyze path/to/repo --base main      # + what your branch changes and what that affects
keel status                                # terminal view of what you are working on right now
keel compare production=origin/main uat=origin/uat   # is each production problem fixed in uat?
keel install-skill path/to/repo --hook     # Claude Code skill, a starter keel.json, and a post-commit view
```

Everything runs on your machine. Nothing in the target repo is installed, imported or executed, and the viewer works offline.

Interactive `keel status` asks for a comparison branch. Use `keel status --base origin/main` once or `keel status --set-base origin/main` to save a local default. Use `git config --local --unset keel.base` to forget it. Keel compares the selected tip with the working tree, including committed branch changes. Remote-tracking refs reflect your last fetch. Hooks using `--commit` never prompt.

## Install

Install the release wheel with [pipx](https://pipx.pypa.io), which gives keel its own environment and puts the
`keel` command on your PATH. The unrelated PyPI package named `keel` is a different tool.

```bash
pipx install https://github.com/saheersk/keel/releases/download/v2.28.0/keel_code_map-2.28.0-py3-none-any.whl
keel --version
```

No pipx yet? `brew install pipx` on macOS, or `python3 -m pip install --user pipx` elsewhere, then `pipx ensurepath`
and open a new terminal. To move to a later release, run the same command with the new link and `--force`
(`pipx upgrade` reinstalls from the link you first used).

Or inside a virtual environment of your own (plain `pip install` outside one is refused by Homebrew and many Linux Pythons):

```bash
python3 -m venv .venv && . .venv/bin/activate
python3 -m pip install https://github.com/saheersk/keel/releases/download/v2.28.0/keel_code_map-2.28.0-py3-none-any.whl
```

The wheel includes the viewer and TypeScript library. Pip installs a third-party
Node binary dependency on supported platforms. For source development use the steps below.
Rebuild the wheel with `python scripts/build_wheel.py` after `npm ci`.

### From source

Needs Python 3.10+ and Node 18+ (Node parses TypeScript and builds the viewer bundle).

```bash
git clone https://github.com/saheersk/keel && cd keel
npm install            # TypeScript parser + builds viewer/vendor.js
pip install -e .       # puts `keel` on your PATH (or use `python3 -m keel`)
```

### Run in Docker

Use the image when you would rather not install Python or Node on the machine, or to run keel the same way on every laptop and build agent. It holds only Python, git and keel with its own Node runtime, runs as a non-root user, and is published for Intel and ARM (Apple silicon, ARM servers) with every release.

```bash
docker pull ghcr.io/saheersk/keel:2.28.0
docker tag ghcr.io/saheersk/keel:2.28.0 keel     # the commands below call it "keel"
```

Tags: the exact version (`2.28.0`) and the minor line (`2.28`, which moves to each patch release). Pin the exact version in CI.

Or build it yourself. The `Dockerfile` has two stages: the first builds the viewer and the release wheel, and the final image keeps only what runs.

```bash
git clone https://github.com/saheersk/keel && cd keel
docker build -t keel .
```

Map a repository. Mount it read-only and write the map to a separate folder. On Linux, pass your own user so the files belong to you.

```bash
cd /path/to/your/repo && mkdir -p .keel-map
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD:/repo:ro" -v "$PWD/.keel-map:/out" \
  keel analyze /repo --out /out --quiet
```

Open `.keel-map/index.html` in a browser, and add `.keel-map/` to your `.gitignore`: a map contains your code. Add `--base main` to compare your branch with `main`, `--architecture` for schema, messaging and contracts, and `--fail-on high` to use the exit code in CI. A comparison reads history from the mounted repository, so mount the whole repository, not a subfolder.

Serve the viewer, including the PR map's branch picker:

```bash
docker run --rm --user "$(id -u):$(id -g)" -p 127.0.0.1:7357:7357 \
  -v "$PWD:/repo:ro" -v "$PWD/.keel-map:/out" \
  keel analyze /repo --out /out --serve --quiet
```

Then open http://127.0.0.1:7357/. Inside the container keel listens on all interfaces (`KEEL_HOST=0.0.0.0`), so **publish the port on `127.0.0.1` as shown**. The viewer shows your code, and its comparison endpoints run git. They also refuse requests that do not come from a page on this machine.

With Compose, from the keel folder:

```bash
mkdir -p .keel-map
KEEL_REPO=/path/to/your/repo KEEL_OUT="$PWD/.keel-map" KEEL_UID="$(id -u)" KEEL_GID="$(id -g)" \
  docker compose -f docker/compose.yaml up --build
```

Build options:
- `--build-arg KEEL_EXTRAS=` leaves out the optional architecture parsers.
- `--build-arg PYTHON_VERSION=3.13` changes the Python base.

The image keeps no state between runs. Its analysis cache lives in `/tmp` inside the container.

## Set it up with an AI agent

Install the repository skill for Codex, Claude Code (default), or both. Choose one command.

```bash
keel install-skill path/to/repo --agent codex
keel install-skill path/to/repo --agent claude
keel install-skill path/to/repo --agent both --hook
```

Codex reads `.agents/skills/keel/SKILL.md`. Keep `keel` on your PATH. From the project, try `$keel trace checkout and show which tests could reach it`. The optional hook prints a local report after each commit.

Alternatively, give your agent this prompt:

> Clone https://github.com/saheersk/keel, read its `AGENTS.md`, and set keel up for my project at `<path>`. Then summarise what it found.

`AGENTS.md` has the exact steps and checks, and limits what the agent may touch in your project.

## How to use it

**Understand a codebase.** `keel analyze <repo> --serve`, then read the **Brief** tab. Click a floor label to highlight it. Click any endpoint in **Explore → API flows**, press **Walk through**, and watch one request travel from the screen to the database.

**Review a branch before merging.** `keel analyze <repo> --base main --serve` opens on the **Change** tab: what changed, every endpoint and screen it can affect, and the tests to re-run. The Map highlights the parts the branch changes and the parts that run that code (**Δ This PR**), and **Only this PR on the map** narrows 3D to them. Add `--report REPORT.md` and paste it into the PR.

**See what each merge brought in.** `keel merges . --branch main --last 5` maps the branch just before and just after each of its last five merges. Open the map and go to **PR map**: it lists the merges (PR number, branch, title, author, size). Pick one to read, in plain words, what it changed, what code uses the changed parts, which tests to rerun and whether it brought new issues, then **See it in 3D** to show only that change. Each merge also gets an **impact report** and a risk (low, medium or high) shown in the list: security (new issues, sign-in checks taken off endpoints, new endpoints, new outside services), performance (requests that now make more database calls or wait on a new outside service, queries in loops), reliability (calls to API addresses that do not exist), API and screens, database tables, and changed code no test runs. `keel merges` prints the risk too. With `keel analyze . --serve` you can pick any branch and map a merge with one click. GitHub, GitLab, Bitbucket and Azure DevOps merge commits and squash merges (`Title (#12)`) are recognised.

**Fix a whole PR at once.** Open a pull request in **PR map** or in Skyline's **PRs** panel. One box lists all of its issues: pick **All**, one kind (**Security**, **Performance**, **Reliability** …) or **New only**, then **Copy fix prompt** for one prompt that covers them all for Codex or Claude Code. **Review individually** lists each issue with its own **Copy fix** button. In Skyline, towers with issues turn red: red towers in Districts, red rings and roofs in PR impact, and red steps inside a tower.

**Keep the map current.** A served map follows git. When you commit, merge or pull, or the base branch moves, `keel analyze --serve` maps the code again in the background, and the open page reloads itself on the same tab and view, Skyline included. About once a minute it fetches from the remote without asking for a password, so a pull request merged on GitHub shows up in **PR map** before anyone pulls. Add `--no-fetch` to skip fetching.

**Compare environments.** Many teams run dev, uat, demo and production from different branches. `keel compare production=origin/main uat=origin/uat demo=origin/demo` maps each one and opens the **Compare** tab: every problem in production, marked *fixed* or *open* in each other environment, plus what is *new* in each and which endpoints were added or removed. The first map is the reference. Each can be a git ref (mapped now), a map folder you built earlier (`keel analyze --out`), or its `graph.json`. Findings are matched by rule, code unit and expression, not line numbers, so moved code still counts as the same problem.

**While you work.** `keel status` in your repo shows what your uncommitted work touches and any breaking points. With the hook (`install-skill --hook`) you see it after every commit.

**Decide what to test next.** Open **Tests**. Filter to *Untested · changes data*; click one; its **Tests** tab lists what a good test should check and copies a ready-made prompt for Claude Code.

**Plan for growth.** Open the **System** view (key `3`). Move the traffic slider: the board shows where your system breaks and why. **Next step** is the cheapest fix at that traffic; **Auto** adds each upgrade at the traffic it becomes needed; **Growth path** lists them all with the traffic for each. Put your real server sizes in `keel.json → capacity.profiles` first.

**Test one feature at a time.** In the System view, pick a feature area (each part of your API) or a single flow from the menu. The board shows only that feature's traffic and the parts of the backend it uses, with its own breaking point and growth path. **Trace a request** flies through the functions one of its requests runs, in order, on the 3D map.

**Fix issues.** Open **Issues**, filter by kind, open one, and use **Copy prompt for Claude Code**. Not a real problem? **Not a problem** copies the `keel.json` entry that hides it.

## The map: five floors

| Floor | What lives there |
|---|---|
| 1 Screens | What people see and click: pages in the web and mobile apps. |
| 2 App logic | Code inside the apps that prepares data and sends requests: hooks, helpers, API clients. |
| 3 API | The server's front doors: one per address and method. |
| 4 Server logic | The back office: route handlers, services, permission checks, background jobs. |
| 5 Data & outside | Where things end up: database tables and outside services (email, storage, payments). |

Tests sit on a sixth floor, hidden until you open the Tests tab. Hover a floor label to read what it means.

The viewer opens on the **Map** (key `1`): a canvas you scroll to zoom, drag to move, and click to go inside, from the whole system down to one function's flow. **Folders** groups by code location, **API** by feature and endpoint. Press `Esc` to go back up. **3D** (key `2`) draws the same units in space; from the Map, **3D of this** shows only the part you are in. The **System** view (key `3`) draws the running parts as boxes with traffic flowing between them; double-click a box to open it in the Map. By default it shows key units only; set **Show → everything** to see every helper.

## What you get

| Tab | What it answers |
|---|---|
| **Brief** | The whole system in short sections with bullet points: what it is, how information moves, how well it is tested, security, speed, ease of change, who knows what. |
| **Change** (`--base`) | What changed, and the blast radius of each change: which endpoints, screens and tests depend on it. |
| **Explore** | Every API flow, screen and table. Click one to trace it floor by floor. **Walk through** flies the camera through each function in call order. |
| **Tests** | Which code each test runs through, the riskiest untested endpoints first, and per unit a checklist of what good tests should check, with a copyable prompt. Add `--coverage coverage.json` for measured line coverage. |
| **Issues** | Security, performance and readability findings plus your team's own rules, each with a plain explanation, engineer detail, a fix and a Claude Code prompt. |
| **People** | Who knows which code (names from git history, never emails), and where only one person has touched it. |

Each endpoint also has a **Load** tab: an estimate of the requests per second where it starts failing, which resource gives out first (database, CPU or worker threads), a live htop-style simulation, and what would raise the ceiling. Put your real server sizes in `keel.json → capacity.profiles`. The numbers are estimates from the code's shape; confirm with a load test.

## In the terminal

`keel status` prints a compact view of the five floors and what your current work touches: changed units, what depends on them, and **breaking points** (calls to endpoints that no longer exist, changed code with no test, new serious issues), then the tests to re-run. With uncommitted changes it compares against `HEAD`, otherwise it shows the last commit. `--all` shows the whole system, and `--commit <sha>` shows one commit.

`keel install-skill <repo> --hook` adds a post-commit hook that prints this after every commit. It never blocks a commit.

## In CI

```bash
keel analyze . --base origin/main --fail-on high --sarif keel.sarif --quiet
```

- `--fail-on high|medium|low` exits with code 1 when a finding at or above that level exists. With `--base` only **new** findings count, so problems already on main do not block every pull request. Name-only guesses never fail a build.
- `--fail-on breaking` exits with code 1 when the change breaks an API contract (OpenAPI, GraphQL, protobuf, tRPC), drops a column code still uses, adds a NOT NULL column with no default, or leaves a topic or queue with consumers but no publisher. `--fail-on risky` also fails on migrations that lock or lose data. Both need `--base` and the `[architecture]` extra, and combine with a finding level.
- `--sarif` writes SARIF 2.1.0 for GitHub code scanning (`github/codeql-action/upload-sarif`), GitLab and Azure DevOps.
- Re-runs are fast: keel caches each analysis outside the repository (`~/.cache/keel`, or `$KEEL_CACHE`). A git ref is cached by its commit, so the `--base` branch is analyzed once; unchanged code is read from the cache in a fraction of a second. `--no-cache` (or `KEEL_NO_CACHE=1`) starts from scratch.

## Correcting the map: `keel.json`

The map is computed from code, so it can be wrong about dynamic calls or framework tricks. Fix it in `keel.json` at the repo root, never by changing code. The keys are `publicEndpoints`, `ignore`, `entrypoints`, `edges.add/remove`, `exclude`, `rules`, `customRules`, `notes`, `watch`, `ui` and `capacity`; [keel/config.py](keel/config.py) documents each one. Each installed skill follows the same rule.

Folders that hold code the product never runs are skipped by default: `fixtures`, `__fixtures__`, `__mocks__`, `testdata`, `samples`, `snippets`, `codefixes`, plus build output and `node_modules`. Leave other folders out with `"exclude": ["path/"]`.

## Languages today

- **Python**: FastAPI and Flask routes (router prefixes, `include_router`, `Depends`), SQLAlchemy models and raw SQL, job queues, boto3/httpx/smtplib/Google clients, pytest tests through fixtures and helpers.
- **TypeScript / JavaScript**: Express routers, CommonJS, `tsconfig.json` paths, Angular routes and templates, injected clients, MongoDB models, Sequelize and raw SQL, BullMQ, Supertest, Jasmine, React and React Native screens, components and hooks, file-based routing, API calls through `api.get(...)`-style clients and `fetch`.

[Map several repositories and configure review rules](docs/stack-review.md).

Adding a framework means adding an extractor under `keel/analyzers/`. See [docs/architecture.md](docs/architecture.md).

## Output

`<out>/index.html` (viewer), `graph.json` (everything, for tools and AI), and with `--report`, a PR-ready `REPORT.md`. `--portable` omits the absolute repository root. Maps still contain source excerpts, file names and contributor names. Review them before sharing.

## Development

```bash
pip install -e ".[dev]" && npm install
pytest            # unit + end-to-end tests over tests/fixtures/sample_app
ruff check .
keel analyze . --serve    # keel maps itself
```

### Releasing

1. Bump the version in `pyproject.toml` and `keel/__init__.py`, update the install lines in this README, and add a `## vX.Y.Z` entry to `CHANGELOG.md`.
2. Merge to `main`, then tag and push: `git tag -a vX.Y.Z -m "Keel vX.Y.Z" && git push origin vX.Y.Z`.

The `release` workflow then:
- builds the wheel
- installs it and maps `examples/shop` with no Node on the PATH
- checks the wheel for local paths
- tests the Docker image, then pushes it to `ghcr.io/saheersk/keel` for Intel and ARM
- publishes the GitHub release with the wheel and the changelog entry

### Benchmark on real apps

```bash
python bench/run.py          # clones OWASP Juice Shop and Instana Robot Shop at pinned commits, maps them, scores keel
python bench/run.py --check  # exit 1 on a missed real problem, a returning false alarm or a missing map part (runs in CI)
```

The answer key is [bench/apps.json](bench/apps.json): problems keel must find, false alarms it must not repeat, and parts the map must show. Juice Shop marks its own vulnerable lines in the source, and the run reports how many of those keel lands on.

`python bench/architecture.py --check` scores architecture links (foreign keys, messaging, contracts, Compose, Kubernetes, Terraform) for precision and recall per type against [bench/architecture.json](bench/architecture.json). Links keel cannot see yet are listed with the reason.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [ROADMAP.md](ROADMAP.md).

## License

MIT

## PR review and local edits

Use `keel watch .` for repeated edits. The watcher reuses parsed files in memory.
In People, choose a contributor and select Owns, Touched, Issues or Untested API.
Narrow issues by severity, filter by filename, then select a result to inspect it.

Save this workflow as `.github/workflows/keel.yml` to update one summary per PR.
Fork and Dependabot PRs receive a job summary without a comment.
The comment lists breaking and risky changes to contracts, schema and messaging. Add `with: {fail-on: breaking}`
to fail the check on them (`risky` also fails on migrations that lock or lose data).

```yaml
name: Keel
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  impact:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: saheersk/keel@v2.28.0
```

### Bitbucket Cloud pull requests

Use a trusted build image with the Keel 2.19 wheel, Git and the architecture extras installed. A report-only example for `bitbucket-pipelines.yml` follows.

```yaml
clone:
  depth: full
pipelines:
  pull-requests:
    '**':
      - step:
          name: Keel impact
          script:
            - python -I -m keel.bitbucket --fail-on breaking
```

The report compares the merge base with the source commit, even when Pipelines checks out a temporary merge. Omit `--fail-on` for an advisory report or use `risky` for the stricter gate. No API token is needed to print the report.

For **trusted same-repository builds only**, add `--comment` and configure a secured repository access token in `KEEL_BITBUCKET_TOKEN` with pull request read and write permissions. Set `KEEL_BITBUCKET_BOT_UUID` to the posting identity's exact UUID including braces. Keel checks both branch tips and updates the bot's marked comment. Never put a write token in a job whose pipeline or scripts can be edited by untrusted contributors. Fork reviews should remain report-only. Bitbucket Data Center is outside this integration.

### Keel Skyline

Choose **Skyline ↗**, press **4**, or open the generated viewer with `?view=city`. Hover a tower to see its file, units and issues. Drag to orbit, Shift-drag to pan and scroll to zoom. **Fly through** starts a guided tour: Keel, a ring-shaped guide, flies to the biggest parts, where people come in, the worst problems, the current change and the package pipes, and says what each one means in plain words. Its face shows how things look: happy, curious, worried or proud. It moves on by itself every two seconds; **Pause** holds a stop and **End tour** stops it. Select a building to isolate a representative path. Each numbered tower is a unit. Select a step to change the caller or destination. **Fit** frames the path. **Back to building** lists its files, issues and connections. Choose **Path** beside any function to follow it. Search also accepts file paths. Press Escape to return to the skyline.

**Journeys** shows what customers do and where they get stuck. Each journey lights the towers it passes through, from the screen to the server, the data it saves and outside services, and red rings mark the places people get stuck. Name the journeys that matter in `keel.json` (`"watch": [{"name": "Complete checkout", "endpoint": "POST /api/orders/checkout"}]`); without a watch list, each screen is a journey. Add a traffic sample to see real failures and slow steps:

```bash
keel analyze . --telemetry traffic.jsonl
```

Without traffic, stuck points come from the code: requests nothing answers, and reliability or performance problems on the way.

**PR impact** has a side panel with the pull request's commits. Pick one, or use the arrows, to light only the towers that commit changed and lower the rest, so you can read a pull request one commit at a time. Each commit lists the files it changed; select one to open its tower. Maps made with `--base` record the commits; with several repositories the panel steps through the changed parts instead.

**Packages** lowers the towers and shows the city's plumbing: water mains run underground along the streets and rise through manholes into each district. A pipe means files in one district import a package from another, and water lights flow toward the code that uses it. Tanks beside the city are outside libraries: the taller the tank, the more files import it. Select a pipe, tank or district to see who uses what, and which libraries your packages ask for in more than one version. keel reads packages from `package.json`, `pyproject.toml` and `requirements*.txt`, and counts only libraries that code really imports.

To see security problems, give keel an audit report. A library with a known vulnerability turns red and leaks into puddles under the streets; select it to see what it affects and how to fix it. keel only reads the report and looks nothing up online.

```bash
osv-scanner --format json -r . > audit.json        # or: npm audit --json, yarn npm audit --json, pip-audit -f json
keel analyze . --audit audit.json
```

Districts group nearby source paths. Building height reflects mapped unit count. Large districts combine adjacent files into at most 49 buildings. Moving lights show a sample of inferred links, not measured traffic. Use **Issues** to highlight towers with findings. **PR impact** highlights changes and affected units when a comparison is loaded. Green includes added, modified and removed units. Use the guide on a flagged step to review the suggested fix.

A path follows mapped edges without executing your project. Automatic expansion stops at 12 hops per direction, avoids cycles and excludes test and removed edges. Pick alternatives to explore other branches up to 32 units. The viewer computes paths in the browser from the loaded graph.

### Measuring viewer performance

With Playwright and Chrome available, run `node bench/frames.cjs maps/shop` on a generated map. Pass additional map directories to compare projects. The benchmark samples browser animation callbacks for three seconds per view at 1440 × 900 and 2× pixel density. Review both mean FPS and the 95th-percentile frame interval. This does not measure GPU presentation or startup time.

## Activity, history and infrastructure costs

```bash
keel analyze . --telemetry traces.json --window-seconds 60 --history v1.0.0 v1.1.0 --serve
keel watch . --telemetry requests.jsonl
keel watch . --architecture --otlp-port 4318  # live journey evidence with the architecture extra
```

Activity accepts an OpenTelemetry OTLP JSON trace export (server spans with
`http.route`, method, status and timestamps), or one HTTP record per JSONL line.
Use route templates, e.g. `{"method":"GET","route":"/users/:id","duration_ms":12,"status":503}`.
Supply `server` for ambiguous log routes. The map retains aggregates only.
Watch a rotated, bounded file. It is re-read on each update. No collector or production
credentials are needed. Use a complete unsampled window for rate comparisons.
Select a route to compare p95 and error counts with simulated overload at that rate.
Client errors and background failures are different from capacity failures.

Run `python bench/load.py sample.jsonl` for a local HTTP smoke test with a fixed delay.
Use the printed flags with `keel analyze examples/shop`. This checks ingestion and
model comparison, not the performance of the real shop.

History accepts ordered git refs, followed by the current map. The Activity tab lists
unit, link and issue counts and API additions/removals. For cost comparisons put your
own monthly per-unit amounts in `keel.json`, e.g.
`{"capacity":{"monthlyUSD":{"scale":80,"replica":120,"cache":30,"queue":45}}}`.
System shows the incremental monthly cost of selected upgrades and flags partial totals.

### Describe your real setup for the System view

The System view draws each server file as its own box, with its own CPU and load. Tell keel what runs around them:

```json
{
  "capacity": {
    "default": "prod",
    "profiles": {
      "prod": {"cores": 4, "workers": 4, "dbPool": 20},
      "dashboard": {"cores": 2, "workers": 2, "server": "dashboard.server.js"}
    }
  },
  "gateway": {"routes": {"/srt": "short-url.server.js"}, "proxyCalls": ["createServiceProxy"]},
  "externals": {"AI_URL": {"name": "AI service", "internal": true}},
  "infra": {
    "loadBalancer": {"kind": "cloud", "targets": 2},
    "proxy": {"kind": "nginx", "timeoutMs": 60000},
    "cache": {"kind": "redis"},
    "database": {"kind": "mongodb", "replicas": 2, "poolPerProcess": 100, "maxConnections": 1500}
  }
}
```

- **Sizes.** A profile with `"server"` sizes that one server. The System view then opens on **each server's own size**. Servers without one use `capacity.default`, or the first profile you gave. keel's built-in sizes appear only when you give none, labelled **example**.
- **`--infra`** reads a Compose or Kubernetes file:
  - App workloads become sizes. Add a `keel.server=dashboard.server.js` label to tie one to its server; otherwise it is matched by name.
  - Redis, database and nginx images become infrastructure parts instead.
  - An Ingress becomes the proxy, and a `LoadBalancer` Service becomes the load balancer.
- **Gateways.** `app.use('/x', createProxyMiddleware(...))`, or a local wrapper around it, is drawn as a gateway in front of the servers. Each path goes to the server whose endpoints sit under it, the one on the same port, or the one with the same name. `gateway.routes` sets one by hand.
- **Outside calls.** A call to `config.AI_URL + '/v1/x'` is named after `AI_URL`. Mark your own services `internal` to draw them as servers, not as outside companies.
- **Infra.** Parts that are already in place are drawn as boxes and marked **in place** on the upgrades, so keel does not offer them again. The checks list flags a proxy that times out before the servers do, and more database connections than the database allows. keel reads only kinds and numbers, never hosts or passwords.
- Route files that no file imports are left out of the System view. Each such file gets one "route not mounted" finding.

## Mixed services and ownership

Go and Java support covers named Go routes (including method-qualified
`http.HandleFunc`), Spring controller mappings, unambiguous method calls and literal
service URLs. Keep service folder names aligned with HTTP hostnames. Dynamic
registration, reflection and ambiguous overloads may leave gaps. Go and Java test
coverage is not inferred from native test suites.

Each finding shows its leading Git contributor as a suggestion. Use **Copy assignment**
to merge an override into the `owners` object of `keel.json`. Keys can be finding IDs
or unit IDs. Unit IDs are preferable for long-lived assignments. Regenerate the map.
**Share handoff** opens the system share dialog when available or copies a draft.
Review the file location and suggestion before sharing. Keel does not send it automatically.

### From request errors to business impact

Open **Monitor** to inspect traffic, trace samples, release history or an existing SARIF report.
Use repository-relative paths and source line numbers to link report entries to the map.
The browser keeps the report in memory until you reload.

With telemetry loaded, open **Business view**, choose a request path and enter the percentage
of failed calls that could become distinct successful outcomes and the value per outcome in USD.
The scenario multiplies those inputs by errors in the sample. Allow for retries, client errors
and multiple requests per customer. The result cannot establish actual lost revenue.

### Architecture intelligence

See [Insights](docs/insights.md) for Helm overlays, transaction and messaging paths, pull request review, runtime calibration and executive briefs.

Install with `python -m pip install -e '.[architecture]'` and run `python -m keel analyze path/to/api path/to/worker --architecture --serve`.
Explore schema relationships, event channels, API contracts and deployment resources from the workspace menu.
Keel applies SQL migrations in order, reads keys and indexes, and flags foreign keys with no index, dead-letter
topics nobody reads and channels with no publisher or consumer. Add `--schema-catalog export.json` to compare
source with a read-only database export. Teams confirm or hide relationships and findings in `keel.json`.
With `--base`, Keel compares the architecture of both commits and lists breaking API, schema and messaging changes with their users and tests.
See [the sample, supported evidence and roadmap](docs/architecture-intelligence.md).
