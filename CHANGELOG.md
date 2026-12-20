# Keel releases

## v2.28.0

- Compare whole-repository counts before and after a PR. Filter down to new findings, inspect the evidence and copy an individual fix prompt with inline confirmation.
- Open the Skyline toolbar menu to present a distraction-free view or save the current map with visible labels as a PNG. Press Escape to restore the controls.
- Expand the mobile inspector, collapse the color key and read larger district labels with collision handling.
- Try a guided checkout review on the landing page. The public sample includes two commits and a recorded 18-second walkthrough. Static demos no longer poll local Git endpoints.

## v2.27.1

- **Nothing hides behind the side panel:** with a panel or tower details open, Skyline aims at the middle of the space that is still open, so the commit, journey or tower you picked stays in view. On phones, where the panel sits at the bottom, the view moves up instead.
- **One place to read:** while a side panel is open, the hint line moves to the top of the panel instead of floating under the city.
- **Labels never overlap:** district labels are measured, and a label that would overlap a bigger district's label, the color key or a panel, or run off the screen, is hidden.
- In Journeys, red means only "people get stuck here": issue roofs stay plain there.
- On screens narrower than 1440px the five Skyline mode buttons sit under the header, so the search box no longer covers the last one, and side panels start below them.
- Links can open Skyline on a mode: `?view=city&mode=journeys` (or `issues`, `changes`, `packages`).

## v2.27.0

- **One review for the whole PR:** open a pull request in PR map, the Change screen or Skyline, and one box lists every issue in it, new and existing: rule findings, sign-in checks taken off, calls nothing answers, breaking contract changes and slower requests. Pick **All**, one kind (Security, Performance, Reliability …) or **New only**, and **Copy fix prompt** writes one prompt for all of them, grouped by kind. **Review individually** keeps a **Copy fix** button per issue. The PR summary now counts the same issues as the box.
- **Pull requests in Skyline:** the **PRs** button lists recent merges and any two branches to compare, like PR map. Picking one opens its review in Skyline, with the issue box and its commits.
- **Red where the problems are:** Districts paints towers with issues red, PR impact puts a pulsing red ring and a red roof on towers with PR issues, and district labels show how many issues they hold. Inside a tower, every step of the path with an issue is red, in the 3D blocks and in the list.
- **The map follows git:** a served map rebuilds itself in the background when you commit, merge or pull, or when the base moves, and the open page reloads on the same tab and view, Skyline included. It fetches from the remote about once a minute (`--no-fetch` turns this off), so pull requests merged on the server show up in the list without a pull. Other branches moving refresh the list in place.
- Branch menus no longer offer `origin` on its own (that was `origin/HEAD`).
- "Only this change" keeps the view you were in, and leaving Skyline goes back to it.

## v2.26.0

- **Customer journeys in Skyline:** a new Journeys button shows what customers do, the towers each journey passes through and where people get stuck. Pick a journey in the side panel to light its route, lower the rest of the city and list its stops in order: screen, server address, server code, saved data and outside services. Moving lights show people on their way; red rings pulse over the places they get stuck.
- **Which journeys:** the actions named in the `watch` list of `keel.json`, each starting from the screen that sends it. Without a watch list, each screen is a journey, followed to the server and the data it uses.
- **Where people get stuck, in plain words:** with a traffic sample (`--telemetry`), real failures ("25 in 100 requests fail here") and slow steps ("some requests take 2.4 seconds"). From the code: requests nothing answers, and reliability or performance problems on the route ("May be slow", "May fail").
- **Tour:** Keel's tour stops at the worst place people get stuck.

## v2.25.0

- **Packages in Skyline:** a new Packages button lowers the towers and shows the city's plumbing. Water mains run underground along the streets and rise through manholes into each district, showing which code uses which package. Outside libraries stand as tanks in a yard beside the city.
- **Leaking libraries:** `keel analyze . --audit report.json` reads an osv-scanner, npm audit, yarn npm audit or pip-audit report. A library with a known security problem turns red and leaks into puddles under the streets. Its panel says what is wrong, what it affects and how to fix it. keel looks nothing up online.
- **Packages in the map:** keel reads `package.json`, `pyproject.toml` and `requirements*.txt` and counts only files that really import a package or library.
- **Guided tour:** Fly through is now a tour led by Keel, a glowing ring whose face shows how things look: happy, curious, worried or proud. It explains the biggest parts, where people come in, problems, the current change and the pipes in plain words, two seconds a stop. Pause holds a stop.
- **Go through a PR commit by commit:** PR impact has a side panel with the pull request's commits, oldest first, plus edits not committed yet. Picking a commit lights the towers it changed, lowers the rest and names the changed files. Maps made with `--base` now record each commit's changed parts.
- **Color key:** every Skyline mode shows what its colors mean. District labels stay plain in Issues and PR impact, so their colors are not mistaken for green or amber.
- Filled Skyline buttons no longer lose their text on hover.

## v2.24.0

- **Ready-made Docker image:** every release now publishes `ghcr.io/saheersk/keel` for Intel and ARM, tagged with the exact version (`2.24.0`) and the minor line (`2.24`). There's no need to clone and build.
- **Automatic releases:** pushing a `vX.Y.Z` tag runs a workflow that builds the wheel and installs it, then maps the example with no Node on the PATH and checks the wheel for local paths. It also tests the image before pushing it, and publishes the GitHub release. A pull request that changes the workflow or the Dockerfile runs the same checks and publishes nothing.
- **"Partial map" notice:** when Node is missing or the TypeScript step fails, the viewer shows what was skipped and how to fix it. The Brief says "Partial map" instead of "API only", and REPORT.md says the same at the top.
- **No Node needed without TypeScript:** a repository with no TypeScript or JavaScript no longer needs Node or gets a notice. A `KEEL_NODE` that points nowhere now counts as "no Node" instead of crashing.
- **Rail tips:** hovering a side tab shows what it answers. The tip sits beside the rail instead of over the next tab.
- The image's build stage runs on the build machine's own platform, so the ARM image builds quickly.

## v2.23.0

- **Maps no longer lose their screens after a Node failure.** If Node was missing or the TypeScript step failed, keel cached the empty result, and later runs kept showing no screens even after Node was fixed. Such a run is no longer cached.
- **Rail grouped like the workspaces:** the side tabs sit under Explore (Flows, Brief, Units, People) and Review (Health, PR map, Tests, Issues, Monitor). A `ui.tabOrder` in `keel.json` still wins.
- **Skyline hover is easier to see:** the tower under the pointer lights up and gets a white outline.
- **Skyline on phones:** districts are named by their last folder, so more labels fit, and the search box reads "Search".
- **Key 4 fix:** opening Skyline with the 4 key no longer types "4" into its search box.

## v2.22.0

- **Run keel in Docker.** A two-stage `Dockerfile` builds the viewer and the release wheel, then ships a small runtime image with Python, git and keel's own Node runtime. It runs as a non-root user.
- **Read-only repository:** mount the repository read-only and write the map to a separate folder. Comparisons with `--base` read history from the mount.
- **Serve from a container:** the image listens on all its interfaces (`KEEL_HOST=0.0.0.0`). Publish the port on the host's 127.0.0.1, and the PR map's branch picker works as it does locally. The git endpoints still refuse pages from other hosts.
- **Compose:** `docker/compose.yaml` maps a repository and serves it on http://127.0.0.1:7357.
- **`KEEL_HOST`** sets the address for `keel analyze --serve`, `keel watch` and its trace receiver. The default stays 127.0.0.1.
- **CI** builds the image and checks mapping, comparison and serving inside the container.

## v2.21.0

- Keep the toolbar short: search stays in the bar, and link, focus, theme, motion, presentation and shortcuts move into a **More** (⋯) menu.
- Rename the side-rail tab that lists every unit from **Explore** to **Units**, so it no longer shares a name with the Explore workspace.
- Hover a Skyline tower to see its file, unit count and issues before you click.
- Open Skyline with key **4**. Its button is marked ↗ because it opens full screen.
- Show "Building the skyline…" until the first frame is drawn.
- Centre the Skyline overview on the whole city and fit it to the screen, so projects with few folders fill the view on phones and laptops.
- Say once that Skyline's moving lights are sampled code links, not live traffic.

## v2.20.0

- Explore folders and files in Keel Skyline with a guided flight, clickable towers, search, issues and a change overlay when a comparison is loaded.
- Select a building or unit to isolate a numbered path, choose an alternate caller or destination and review fixes with the Keel guide.
- Keep 3D and Business view controls separate at split-window widths and use two toolbar rows on small screens.

## v2.19.0

- Open a project overview and jump to its map, issues, coverage or simulation. Keep the feature picker, server size and traffic controls together above the diagram.
- Review Bitbucket Cloud pull requests with the same impact report and optional gates as GitHub.
- Add a repeatable browser benchmark and regression checks for navigation, idle redraws and reduced motion.

## v2.18.0

- Coalesce map paints, reuse the minimap, narrow link hit tests and stop drawing when idle.

## v2.17.0

- Animate system traffic on a viewport-sized canvas with cached path lengths and a bounded particle count.

## v2.16.1

- Reuse projected labels during 3D camera movement and suspend label updates outside the scene.

## v2.16.0

- A pull request opens on what it touches: a risk verdict, affected customer actions or entry points, tables, untested code and new problems, with a button that copies the summary as a pull request comment.
- TypeScript monorepos map end to end: workspace package imports, calls on class instances, dynamic imports, wrapped Pages Router handlers, imported HTTP helpers and tRPC client calls. On a cal.com booking change, keel now finds 12 APIs and 8 screens where it found none.
- A clean change that reaches 10 or more entry points is now medium risk. Screens named Page or Index are named by their route.

## v2.15.0

- Executive reliability targets, configurable exposure estimates, shared dependencies and exportable briefs.

### v2.14 milestone

- Operations groups request failures, replays traces and compares database timings and traffic with load tests.

### v2.13 milestone

- Review compares watched actions, suggests reruns and provides local agent prompts.

### v2.12 milestone

- Topology adds evidence scores, transaction order, wait cycles, messaging paths, local Helm rendering and workload comparisons.
- Added a Compose regression benchmark covering 20 pinned repositories.

## v2.11.0

Keel v2.11.0 adds trace evidence to Business journeys and improves architecture mapping.

- Compare predicted table writes with OpenTelemetry database attempts. Select a table to inspect the relationship, including writes outside the prediction.
- Run `keel watch . --architecture --otlp-port 4318` to refresh evidence while keeping your current journey open.
- Map static Helm selectors, simple chart defaults, Go RabbitMQ bindings and consumers, and SQLModel foreign keys.
- All 111 checked relationships matched across four pinned samples. This result applies only to those examples.

[Try the synthetic checkout trace](https://keel.saheersk.in/demo/?architecture#Business) · [Install the wheel](https://github.com/saheersk/keel/releases/download/v2.11.0/keel_code_map-2.11.0-py3-none-any.whl)

Keel reads chart metadata without executing Helm. Trace matching requires server and database spans in the same export batch. A database attempt can roll back.

## v2.10.0

Keel v2.10.0 brings customer journeys, schema relationships and cross-repository review into a single workspace.

- Follow a customer action from its API to linked tests and possible table writes. Expand the evidence to see the shortest mapped path.
- Trace foreign keys to individual columns and filter portfolio findings by repository.
- Exclude removed database links and dropped tables from current storage relationships. Resolve cross-repository tables in the target repository.
- Try the [checkout journey](https://keel.saheersk.in/demo/?architecture#Business), [shop schema](https://keel.saheersk.in/demo/?architecture#Schema) and [two-repository portfolio](https://keel.saheersk.in/topology/?architecture#Portfolio).

Paths are inferred from source. A possible write does not prove a transaction ran.

[Download the Python wheel](https://github.com/saheersk/keel/releases/download/v2.10.0/keel_code_map-2.10.0-py3-none-any.whl)

## v2.9.0

**What a change breaks in contracts, schema and messaging.** With `--base`, Keel maps the architecture of both commits and checks every change.

- **API contracts:**
  - removed OpenAPI operations, GraphQL fields and types, gRPC methods and messages, and tRPC procedures
  - inputs that are new and required, or that became required
  - removed response fields and changed types
  - protobuf fields removed without reserving them, or renumbered
- **Schema:**
  - columns or tables dropped or renamed while code still uses them, with the file and line of that code
  - `NOT NULL` columns with no default on an existing table
  - indexes built without `CONCURRENTLY`, `SET NOT NULL` and column type changes, marked risky
- **Messaging:** a topic or queue left with consumers but no publisher, or the reverse. Keel names the new channel when one appeared.
- **Users and tests:** each change lists who uses it and the tests that reach that code. Clients outside the mapped repositories are stated as not visible.
- **Where it shows:** a Contracts and schema card in the PR map, the PR risk line, Portfolio, marked fields on each table or contract, REPORT.md and the Action comment.
- **CI gate:** `--fail-on breaking`, or `--fail-on risky` to include risky migrations. The GitHub Action takes `fail-on:`.
- **More contract detail:** OpenAPI parameters and request and response fields, GraphQL arguments and types, and protobuf messages. Names and types only; examples and defaults are never kept.
- **Accuracy benchmark:** `bench/architecture.py` scores precision and recall per link type against a checked answer key, in CI. It found and fixed two gaps:
  - Python channel names held in class constants
  - Terraform references between files of one module
- **CI** now runs the architecture browser test on a sample and on a comparison.

## v2.8.0

**Schema and event lineage, with team corrections.** Everything in Architecture is now Community; the Enterprise preview label is gone.

- **Schema:** reads primary keys, unique constraints and indexes, from SQL, SQLAlchemy and Alembic. Each foreign key is labelled one-to-one or many-to-one.
- **Migrations:** SQL files are read in natural order (`V2` before `V10`). Dropped columns, renamed columns and tables, dropped tables and dropped indexes are applied in that order.
- **Database drift:** `--schema-catalog export.json` compares source with a read-only `information_schema` export. It shows tables and columns that exist only in the database, or only in source.
- **Messaging:**
  - Kafka consumer groups appear on each subscription.
  - Dead-letter and retry topics are linked to their source topic.
  - RabbitMQ dead-letter exchanges are read from `queue_declare` and `assertQueue`.
  - Debezium connectors show their snapshot mode.
- **Findings:**
  - foreign keys with no index
  - dead-letter topics nothing reads
  - channels with no publisher or no consumer in the mapped repositories
  - database drift

  Each finding keeps its file and evidence, and appears on the resource, in **Portfolio** and in the report.
- **Team corrections in `keel.json`:** `architecture.confirm` marks a link "Confirmed by team". `architecture.ignore` removes a wrong link or hides a finding by its id. Rules that match nothing are listed.
- The open section's own relationships come first, so Locks leads with lock links.

```bash
pipx install --force "keel_code_map[architecture] @ https://github.com/saheersk/keel/releases/download/v2.8.0/keel_code_map-2.8.0-py3-none-any.whl"
```

## v2.7.0

**Architecture intelligence preview (opt-in).** `keel analyze <repo> [<repo>...] --architecture` reads source files, with no database, broker or cluster connection, and links what the code map alone cannot see:

- **Schema:** tables, foreign keys, SQLAlchemy models, query joins and row locks.
- **Messaging:** literal Kafka and RabbitMQ calls, exchange bindings, Debezium CDC and default topics.
- **Contracts:** OpenAPI paths, GraphQL operations, proto services and common tRPC patterns.
- **Infrastructure:** Dockerfile stages, Compose, Kubernetes selectors, Terraform references and Ansible roles.
- **Locks:** static lock requests, plus an optional offline wait snapshot (`--lock-snapshot`).
- **Organization:** cross-repository code links and shared channel names.

Every link keeps its evidence and file; guessed or name-only matches are marked **Verify**.

Open it from **Brief → Explore architecture** or the workspace menu. The selected resource sits in the middle, with incoming links on the left and outgoing on the right. **Business** lists configured journeys and test gaps; **Portfolio** (Enterprise preview) lists repositories and the links to verify.

It needs three optional packages:

```bash
pip install 'sqlglot>=27,<30' 'graphql-core>=3.2,<3.3' 'python-hcl2>=7,<8'
```

See `docs/architecture-intelligence.md` for the sample, what is supported and the limits.

```bash
pipx install --force https://github.com/saheersk/keel/releases/download/v2.7.0/keel_code_map-2.7.0-py3-none-any.whl
```

## v2.6.0

- Explore, Review and Simulate workspaces with service grouping, flow highlighting, layout controls and architecture comparisons.
- Monitor groups request errors by service and route, shows successful and failed server traces, and compares architecture layers across releases.
- Import an existing SARIF report in Monitor → Security to review guidance and jump to matching source. Report data stays in the current tab.
- Business view estimates the potential value of recovering failed requests using assumptions you enter. Estimates are scenarios, not measured revenue.
- Added regression checks for the business calculator, SARIF navigation, trace privacy and release snapshots.

```bash
pipx install --force https://github.com/saheersk/keel/releases/download/v2.6.0/keel_code_map-2.6.0-py3-none-any.whl
```

## v2.5.1

- **PR map in a folder of a larger repository** lists only the merges that changed files in that folder. Before, mapping a subfolder listed every merge of the whole repository.

```bash
pipx install --force https://github.com/saheersk/keel/releases/download/v2.5.1/keel_code_map-2.5.1-py3-none-any.whl
```

## v2.5.0

See what each merge brought in, and what it puts at risk.

- **Recent merges in the PR map.** The PR map lists the latest merges into a branch: PR number, merged branch, title, author, when, files and lines. GitHub, GitLab, Bitbucket and Azure DevOps merges and squash merges are recognised. With a served map, pick any branch and map a merge with one click; a map opened as a file shows the command. New: `keel merges . --branch main --last 5`.
- **Each merge in plain words.** What it changed, what uses the changed code, the screens and requests that go through it, the tests to rerun, then what changed floor by floor. **See it in 3D** shows only that change, with the changed units named.
- **Impact report and risk.** Low, medium or high, with the reasons, on each merge in the list and on its page. One card per area:
  - security: new issues, sign-in checks taken off an endpoint, new endpoints, new outside services
  - performance: requests that now make more database calls or wait on a new outside service, queries in loops
  - reliability: calls to API addresses the server does not have
  - API and screens, database tables, and changed code no test runs
- **Fast 3D on big maps.** Units and links are drawn in batches: on a 16,000-unit map with everything shown, 3D runs at 60 fps instead of about 4.
- **Also.** Comparison pages are titled like `main ← #61 dev`, the header names the branch that was mapped, units that are not the point are light grey in the light theme, and `?tab=` links open their tab.

```bash
pipx install --force https://github.com/saheersk/keel/releases/download/v2.5.0/keel_code_map-2.5.0-py3-none-any.whl
```

## v2.4.0

A new workspace: one look across every screen, and the parts that were hard to find are now one click away.

- **Design.** One set of colours, spacing and type for every screen, in dark and light, with smaller, calmer text. The light theme passes 4.5:1 contrast.
- **Flows-style Map.** Boxes are cards with a type icon, the floor's colour and more detail as you zoom in. The Map can be used from the keyboard and by screen readers.
- **3D.** It opens framed on what you picked in the Map or Flows, shows only floors with content, and keeps the overview calm until you pick something. **Fly along** moves the camera down a request one step at a time. View settings sit behind one button.
- **Detail panel.** Three tabs (Overview, Load, Tests). Overview reads in order: what it is, risk, the fix, how a request flows, connections, the code. The main action stays pinned at the bottom.
- **PR map without the terminal.** With `keel analyze . --serve`, `keel branches --serve` or `keel watch`, pick two branches in the app; Keel maps both, shows its progress and opens a before/after view (totals, what was added or removed, issues fixed or introduced). The server answers pages on this machine only.
- **First run.** A three-step guide: pick a request, walk it, open its issues.
- **System.** Lanes for clients, edge, services, data and outside; a legend; fit-to-screen for large systems.
- **Issues.** Group by feature or by rule; a severity bar that filters when clicked.
- **Phone.** Bottom navigation, sheets instead of side panels, larger touch targets.
- **Also.** Smooth view changes, share links to a view, tab or walkthrough step, a `?` shortcuts card, and a progress line in the terminal while large repositories are mapped.

```bash
pipx install --force https://github.com/saheersk/keel/releases/download/v2.4.0/keel_code_map-2.4.0-py3-none-any.whl
```

## v2.3.0

The System view now matches the real setup.

- **Server sizes (I31, I36).** Each server is its own box with its own CPU and load, and the system's limit is the first server to fill up.
  - A profile with `"server": "dashboard.server.js"` sizes that one server. The view then opens on each server's own size.
  - `--infra` workloads are tied to their server by a `keel.server` label, or by name.
  - With sizes given, keel's built-in dev and prod are hidden. Without them, they are labelled "example". `capacity.default` picks the size the rest use.
- **Routers (I32–I34).**
  - `app.use('/agent', makeAgentRouter(deps))` and `router.use('/x', (req, res, next) => X(req, res, next))` are followed to the server that mounts them.
  - Route files that no file imports get one "route not mounted" finding, and are left out of the System view and the simulator.
- **Gateway (I35).** Proxy mounts (http-proxy-middleware, express-http-proxy, or a local wrapper) are drawn as a gateway in front of the servers. Each path goes to its server by endpoint paths, port or name, or by `keel.json → gateway.routes`. Failing the gateway fails only the servers behind it.
- **Redis (I37).** Redis is its own box, not a database table, and its operations no longer count as database queries. The cache upgrade becomes "cache hot reads in the Redis you already have".
- **Outside calls (I38).** `config.AI_URL + '/v1/x'` is named after `AI_URL`. `keel.json → externals` renames it, and `internal: true` draws it as one of your own services. Calls whose host is built at runtime share one "address built at runtime" box.
- **Infrastructure (A19).** `keel.json → infra`, or Redis, database and nginx images, Ingress objects and LoadBalancer Services in the `--infra` file, add a load balancer, proxy, cache and database replicas to the board.
  - Upgrades already in place are marked "in place" and are not offered again.
  - A new **Checks** list flags a proxy that times out before the servers do, and more database connections than the database allows.

```bash
pipx install --force https://github.com/saheersk/keel/releases/download/v2.3.0/keel_code_map-2.3.0-py3-none-any.whl
```

## v2.2.2

- Clicking an issue frames its path. In 3D the camera centres on the issue's units at a distance that fits them between the panels, instead of zooming into empty space when the path has one or two units.
- An issue whose unit has no endpoint above it shows the unit's direct callers and callees, not one lone box.
- On the Map, an issue's flow opens from the current view, so Esc goes back to where you were.

```bash
pipx install https://github.com/saheersk/keel/releases/download/v2.2.2/keel_code_map-2.2.2-py3-none-any.whl
```

## v2.2.1

- Link front-end URLs joined as `ApiUrls.X + '/' + id` (and longer joins such as `+ '/lines/' + n`): the registry value is the leftmost part of the `+` chain (I29).

```bash
pipx install https://github.com/saheersk/keel/releases/download/v2.2.1/keel_code_map-2.2.1-py3-none-any.whl
```

## v2.2.0

- Say why each endpoint has no front-end caller: only tests call it, outside systems (webhooks, OAuth, cron, health), a different method, an ambiguous match, server-to-server, tRPC (not followed yet), or nothing found. The report and Explore → API flows show the link rate and the breakdown; `graph.json` has it under `callers`.
- Resolve front-end URLs built from class fields (`private host = this.hostServer + '/api/Products'`, then `${this.host}/${id}`), and from `+` string constants.
- Link calls through a client whose base URL ends in a version (`baseURL: .../v2` calling `/bookings` for `/v2/bookings`).
- Map finale-rest / epilogue resources (list and item routes, including ones built in a loop over models).
- Treat `app.post('/x', check)` followed by `app.post('/x', handler)` as one endpoint whose guards include `check`, as Express runs it.
- `request.get('Authorization')` (a header read) and `fetch('/ring.mp3')` (a file) are no longer reported as calls to missing endpoints.
- An issue's owner is now whoever last changed the flagged line (`git blame`), falling back to the file's top committer.
- The viewer asks for `live.json` only on maps served by `keel watch`; the loading-screen signal stays hidden until it moves.

```bash
python -m pip install https://github.com/saheersk/keel/releases/download/v2.2.0/keel_code_map-2.2.0-py3-none-any.whl
```

## v2.1.0

- Link a front-end call when the same route is mounted by several server files and every match runs the same handler (I28). Endpoints show which server files serve them. Matches that run different code stay ambiguous.
- Map Prisma: models in `.prisma` schemas become tables (named by `@@map`), and `prisma.x`, `this.prisma.x` and `tx.x` calls become reads and writes.
- Count a sign-in check written inside a Next.js, NestJS or Python handler (a session or user lookup that returns 401 or 403). Express verdicts are unchanged.
- New loading screen with the project name, commit and real progress steps.

```bash
python -m pip install https://github.com/saheersk/keel/releases/download/v2.1.0/keel_code_map-2.1.0-py3-none-any.whl
```

## v2.0.0

- Add local OTLP monitoring, failed request timelines, clearer mapping uncertainty and expanded pull request summaries.
- Add Health, owner and status filters and portable team assignments.
- Add resource profiles from manifests and per-endpoint load interpolation. See the [operations guide](docs/operations.md).
- Replace the landing video and screenshots with Map, 3D and System examples.

## v1.7.1

- Simplify navigation to Map (1), 3D (2), and System (3). Retire Game and migrate saved Game preferences to 3D.
- Regenerate existing maps after upgrading to replace the embedded viewer.

```bash
python -m pip install https://github.com/saheersk/keel/releases/download/v1.7.1/keel_code_map-1.7.1-py3-none-any.whl
```

## v1.7.0

- Parse Go and Java with Tree-sitter. Trace named Go routes and Spring controllers, local calls, and supported cross-service HTTP calls.
- Show inferred or assigned issue owners. Share a handoff with the system share dialog or copy it to the clipboard.
- Install the GitHub release wheel with the viewer, TypeScript parser, repository skill and a packaged Node runtime dependency.

```bash
python -m pip install https://github.com/saheersk/keel/releases/download/v1.7.0/keel_code_map-1.7.0-py3-none-any.whl
```

## v1.6.0

- Import OTLP JSON server spans and JSONL requests. Group errors by route and status, refresh watched files, and compare measured p95 with a load estimate.
- Review architecture history across Git refs. Compare monthly upgrade costs using supplied prices.
- Link Next.js API handlers, including generic Pages Router dispatchers. Improve local service matching.
- Exercise all views and contributor cards with a dense browser fixture and screenshot artifacts. Run a bounded loopback benchmark for the comparison workflow.

## v1.5.0

- Filter the People cards by ownership, touched code, issue severity and untested API. Use readable System zoom, scrolling and focused connections.
- Install for Codex or Claude Code. Watch local edits with reusable parser state.
- Compare moved findings without line-number churn. Use stable SARIF fingerprints, indexed test reach and cached findings.
- Add PR summaries and benchmark FastAPI and NestJS routes. Recognize more framework sign-in conventions and exclude regex calls from shell warnings.

## v1.4.0

### CI
- `keel analyze --fail-on high|medium|low` exits 1 when a finding at or above that level exists; with `--base`, only findings the change introduced count. Name-only guesses never fail a build.
- `--sarif <file>` writes SARIF 2.1.0 (GitHub code scanning, GitLab, Azure DevOps), with `security-severity` on security rules.
- **Cache.** Analyses are cached outside the repository (`~/.cache/keel` or `$KEEL_CACHE`): a git ref by its commit, the working tree by a fingerprint of the files keel reads. Unchanged code re-runs in a fraction of a second, and the `--base` branch is analyzed only once. `--no-cache` / `KEEL_NO_CACHE=1` turns it off. Git ownership is cached by commit too.
- **Benchmark on real apps** (`bench/`): OWASP Juice Shop and Instana Robot Shop at pinned commits, scored against an answer key of real problems, past false alarms and map parts. Runs in CI.

### Precision (1.3 retest and the benchmark)
- **I24.** String-only methods (`trim`, `toLowerCase`, `split`, `replace`, ...) return strings, so the value can no longer carry `{"$ne": ...}`: no NoSQL or mass-assignment finding after them. Regex, SQL, shell and path findings still follow them.
- A safe path into a function no longer hides an unsafe one into the same function. When several paths reach one line, the finding shows the traced one first and lists the others.
- `eval` and shell commands on a payload-named parameter stay high; a regex from one is medium.
- SSRF only when the caller controls where the request goes: `'http://' + host + '/product/' + sku`, `` `http://${host}/x/${id}` `` and `'http://{user}/check/{id}'.format(...)` keep the host fixed.
- `['jpg', 'png'].includes(x) ? x : 'jpg'` is an allow-list, not request data.
- Passwords in test files are low, not high.
- Sample and fixture folders (`fixtures`, `__mocks__`, `testdata`, `samples`, `snippets`, `codefixes`) are skipped by default. On Juice Shop this removed 9 SQL-injection reports from code-fix snippets.
- Legacy MongoDB `update(filter, doc)` and `remove(filter)` are checked (found Juice Shop's `noSqlReviewsChallenge`); Sequelize `update(values, { where })` and `instance.update(values)` are not filters.


### Map: microservices and more data stores (found on Robot Shop and Juice Shop)
- Raw MongoDB driver collections (`db.collection('users')`) are tables, with reads and writes.
- Redis and ioredis clients are a data store; `get` and friends are reads, `set`, `del`, `incr` and friends are writes.
- Sequelize models (`User.init(..., { tableName, sequelize })`, `sequelize.define`) are tables; `destroy`, `upsert`, `increment` count as writes.
- Calls between services link to the other service's endpoint: `request('http://' + catalogueHost + ':8080/product/' + sku)` in Node and `requests.get('http://{user}:8080/check/{id}'.format(user=USER))` or f-strings in Python, where the host variable's default (`process.env.X || 'catalogue'`, `os.getenv('X', 'user')`) names the service folder or repo.
- `request`, `got`, `needle` and `superagent` count as HTTP clients.
- RabbitMQ (`basic_publish`) and Celery (`send_task`) publishes are background work, named by routing key or exchange.
- `export { User as UserModel }` is followed, so imports of the alias reach the model.

### Viewer
- People tab: each person shows the areas they own (with their share), what they touched most recently and when, the API they own and how much of it is untested, issues in their code, and the code only they have changed. A team list shows folders that only one person knows.
- Spin is on by default in 3D; turning it off is remembered.
- Issues tab: filter by severity (High, Medium, Low) with counts; issues are sorted by severity, then confidence. Name-only guesses are hidden behind a **Show guesses** button.

- The 3D glow is off by default; the **glow** checkbox turns it on and the choice is remembered.

## v1.3.0

Findings people can trust (request data is traced through the code, every finding says how sure keel is, one cause is one finding), and `keel compare` for branches and environments.

### Compare branches and environments
- **`keel compare production=origin/main uat=origin/uat demo=origin/demo`** maps each one (or reads a saved map folder or `graph.json`) and prints, for each production problem, whether it is fixed or still open in every other environment, what is new there, and which endpoints were added or removed.
- The written map opens on a **Compare** tab with the same table; click a problem to see only its path.
- Findings are matched on rule, unit and code expression, never on line numbers.

### PR view
- A map built with `--base main` opens the Map with **Δ This PR** on: changed parts outlined in amber, parts that run the changed code dashed, the rest faded, with changed and affected counts on every box.
- **Only this PR on the map** (Change tab) shows just the changed and affected units in 3D and Game and frames them.

### Upgrading

- **Finding ids change** for injection, SSRF, eval and the per-endpoint flow rules (global model, owner check, unbounded list). Entries in `ignore` that name these rules by id may need updating.
- **Sign-in verdicts change** when there is no `keel.json`: app-wide middleware (logging, body parsing, CORS, passport setup) no longer counts as sign-in, so public routes show "No sign-in detected" again.

### Findings
- **Request-data tracing (taint).** Values from `req.body`, `req.query`, `req.params`, headers and cookies are followed through variables, destructuring, string building and calls into other functions (up to 5 deep). New and moved rules: SQL injection (`sequelize.query`, `knex.raw`, `$queryRawUnsafe` built from request text), NoSQL operator injection, regex injection, SSRF, eval, shell, path traversal, mass assignment. Each finding shows the value path, e.g. `req.body → entry → S.handle() → filter`.
- **Confidence on every finding:** exact, likely or name-only. Lists are sorted by severity and confidence; name-only matches are low severity.
- **One finding per root cause.** A problem in a helper reached from many endpoints is one finding with the list of endpoints, and every cause on an endpoint is kept (a harmless one no longer hides a dangerous one).
- `req.params` values are strings and are no longer reported as operator injection; Sequelize `{ where }` filters are not NoSQL.
- `unbounded-list` fires only for a list returned to the caller with no page size and no filter on a narrow key (id, user, owner, email, or `tenancy.narrowKeys`).

### Map
- One endpoint for one handler mounted under several paths, with an "also mounted at" list; front-end calls to any of the paths link to it.
- Imports through `tsconfig.json` `baseUrl` and `paths` (including `extends`) are followed, and `` `${ApiUrls.X}/${id}` `` URLs are resolved.
- A base URL keel cannot resolve (`this.hostServer + '/rest/x'`) no longer turns the call into a missing endpoint.
- Flask routes and blueprints are read.
- Files skipped as generated say so, and `limits.alwaysRead` reads them anyway.

### Viewer
- Map: **← Back** button, and the browser Back button or trackpad swipe now goes up one level instead of leaving the page. Esc goes up a level before it clears the selection. In 3D, **× show all** leaves a part opened from the Map.
- System view: the feature and traffic menu is larger and readable in the dark theme.
- Clicking an issue shows only its path (screens, endpoints, the calls in between, what the problem unit touches) and frames it; in the Map it opens the problem unit's flow.
- Map: **+ / − / Fit / ↑** buttons. + goes into the nearest box, − comes back out a level.
- System view: zoom with the wheel or buttons, drag to move, and click a part to see what it does, its busiest endpoints, tables, callers or jobs. Double-click still opens it in the Map.

## v1.2.0

Large codebases open as a zoomable Map, and the map and findings are more accurate (all 17 issues from the 1.x field report).

### Upgrading from 1.1.0

Run `keel analyze` again to rebuild existing maps with the new viewer. Expect:
- **Handler names change.** Unnamed route handlers are now named after their route, so a `keel status --base` comparison against a map built with 1.1.0 shows them as changed once.
- **Findings change.** Some security findings change severity or disappear, and some new rules fire for the first time.

### Large codebases

- New **Map** view (key `1`, the default): a zoomable canvas you click into, from the whole system to folders, files and one function's flow. It draws one level at a time, so a 60,000-unit codebase opens in under a second and stays at 60 fps. Switch between **Folders** and **API** (features → sub-features → endpoints). Boxes on the right show what this level talks to outside itself. **3D of this** shows only the part you are inside. It replaces the 2D view.
- System view: double-click a box to open that part in the Map. Big systems show the busiest outside services and group the rest. Endpoint counts per server are fixed, and maps that list servers as objects no longer break the view.
- Big maps (over 3,000 units) load a lighter `graph.js`: source code moves to `code/` files fetched when you open a unit's code, and links are stored compactly. On a 63,000-unit map this cuts the first load from 55 MB to 25 MB (2 MB gzipped). `graph.json` keeps the full format for tools.

### Map accuracy (from the 1.x field report)

- Express sign-in middleware wrapped in an arrow function, `(req, res, next) => Auth.verifyToken(req, res, next)`, now counts as sign-in. Role middleware wrapped the same way, `requireRole(['ADMIN'])(req, res, next)`, keeps its roles. Without `auth.middleware` in keel.json, the route's own middleware names are used. (I1)
- Angular URL registries kept as exported objects (`ApiUrls.ORDERS`) are read across files, including aliases like `const domain = environment.apiDomain`. The path part of the base URL (`https://api.example.com/api`) comes from the environment file, or from `http.baseUrlVars: {"domain": "/api"}`. (I4)
- Collection names passed as constants (`conn.model(COLLECTION_NAMES.ORDERS)`) resolve to the real table. A name that cannot be resolved, such as a helper's `modelName` parameter, no longer becomes a table. (I5)
- Angular NgModule lazy routes keep the parent path (`/users/list`) and inherit parent guards. Duplicate guard names are removed. (I6)
- Express apps built inside test files no longer add endpoints or servers. (I7)
- `conn.model('x').findOne()` written inline counts as a query on `x`, for reads, writes and query-in-loop. (I14)
- Unnamed route handlers are named after their route (`GET /orders/:id handler`), so editing a line above them no longer marks them as changed. (I15)
- Files up to 1.5 MB are read; big files are skipped only if they look minified or generated. A call into a skipped file shows as a "not read" step instead of ending the flow silently. (I17)

### Findings people can trust

- FastAPI sign-in classes named `JWTBearer`, `HTTPBearer`, `OAuth2PasswordBearer` or `APIKeyHeader` count as sign-in. (I2)
- The owner check ignores comments and variable names. It looks for an owner field in the query filter, or a comparison after the lookup. Set `tenancy.ownerFields` to name your own fields. (I3)
- NoSQL operator injection is high only when request data reaches the filter without validation. A filter merely named `query` is low. A filter of fixed values is not flagged. (I8)
- Floating-promise findings point at the call itself and name it. Every JS rule's detail shows the exact expression. (I9)
- New for JavaScript: `eval` / `new Function` / string timers (I11), SSRF and missing timeouts on `axios`, `fetch` and `got` in request paths (I13). Secret names like `accessToken` and `WHATSAPP_API_KEY` are caught (I12).
- New rule `security.webhook-signature`: a POST webhook whose code never reads a signature header or computes an HMAC. Commented-out checks do not count. Add header names under `webhooks.signatureHeaders`. (I16)

## v1.1.0

- [Simulate an inventory outage](https://keel-landing-sage.vercel.app/demo/?simulate=table:table:inventory&feature=area:orders) in the example shop. Choose a feature, endpoint, or the whole system.
- Click a component or choose a handler or table to see exposed endpoints, dependency paths, linked screens and effects outside the selected scope.
- Compare failures and background delays before and after a proposed repair. Adjust outage share, assumed recovery and available spare capacity.

Results are estimates from static dependencies and selected assumptions. Keel sends no test traffic and makes no infrastructure changes. Regenerate existing maps to include the simulator.

## v1.0.0

- Follow a request on the map. Step through callers, request arguments and database operations at your own pace. Open findings and test gaps directly from the walkthrough.
- Link Express, Angular, React and FastAPI across local repositories. Trace CommonJS imports, class methods, MongoDB collections and worker queues.
- Review inferred permissions, database connection sources, blocking operations, missing timeouts and paired audit writes. See [stack review](docs/stack-review.md) for settings.
- Import measured line coverage from Istanbul, LCOV or coverage.py. Static reach remains separate from measured execution.
- Choose a production branch in interactive terminal sessions. Use `keel status --base origin/main` for one run or `keel status --set-base origin/main` for a repository default.
- Explore the updated demo, responsive landing page and self-map. Limit the number of rendered nodes on large graphs while keeping the full index searchable.

### Upgrading from 0.1.0

Use Python 3.10+ and Node 18+. From the checked-out release, run `npm ci` and `python -m pip install -e .` in a virtual environment. Regenerate existing maps to get the updated viewer. Method-level IDs can change, so check any manual links, notes and ignored findings.

Keel infers paths from source. It cannot observe live request values, prove authorization or measure production capacity. Generated maps can contain source excerpts and contributor names. Review them before sharing.
