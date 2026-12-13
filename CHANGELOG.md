# Keel releases

## Unreleased

- New **Map** view (key `1`, the default): a zoomable canvas you click into, from the whole system to folders, files and one function's flow. It draws one level at a time, so a 60,000-unit codebase opens in under a second and stays at 60 fps. Switch between **Folders** and **API** (features → sub-features → endpoints). Boxes on the right show what this level talks to outside itself. **3D of this** shows only the part you are inside. It replaces the 2D view.
- System view: double-click a box to open that part in the Map. Big systems show the busiest outside services and group the rest. Endpoint counts per server are fixed, and maps that list servers as objects no longer break the view.
- Big maps (over 3,000 units) load a lighter `graph.js`: source code moves to `code/` files fetched when you open a unit's code, and links are stored compactly. On a 63,000-unit map this cuts the first load from 55 MB to 25 MB (2 MB gzipped). `graph.json` keeps the full format for tools.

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
