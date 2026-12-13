# Architecture

keel turns source code into a graph, then explains the graph. Nothing in the target repository is imported or executed.

```
source ─► analyzers ─► linking ─► graph floors ─► keel.json corrections
                                                     │
            ┌──────────────┬──────────────┬──────────┴───┬──────────────┐
          diff         coverage       findings         brief         owners (git)
            └──────────────┴──────────────┴──────┬───────┴──────────────┘
                                               graph g
                           ┌───────────────┬──────┴──────┬───────────────┐
                       site (viewer)    report (md)   terminal       graph.json
```

## Modules

| Module | Job |
|---|---|
| `analyzers/python.py` | stdlib `ast`: functions, calls, FastAPI routes, SQLAlchemy tables and raw SQL, jobs, outside services, pytest tests. Reports files it cannot parse. |
| `analyzers/typescript.mjs` | TypeScript compiler API: screens, components, hooks, functions, JSX renders, HTTP calls. Run by `analyzers/typescript.py` under Node. |
| `analyzers/__init__.py` | Runs both analyzers and merges them into one graph. |
| `linking.py` | Matches app HTTP calls to server endpoints (`/orders/${id}` → `/orders/{order_id}`); a call with no match becomes a *missing endpoint*. Links tests to the endpoints they hit. |
| `graph.py` | The five floors, edge cleanup, adjacency and reachability. |
| `config.py` | Loads `keel.json` and applies corrections: exclude, edges, notes, entry points. |
| `diff.py` | Compares two analyses (via `git archive`, so the working tree is untouched): changed units and everything upstream of them. |
| `coverage.py` | Static reach of each test, plus measured line coverage from coverage.py JSON. |
| `findings.py` | Security, performance and readability rules, and team-defined `customRules`. Each finding has a plain explanation, engineer detail and a fix. |
| `brief.py` | Plain-English sections with short bullet points. |
| `pipeline.py` | The whole run, start to finish. |
| `report.py`, `terminal.py`, `site.py` | The three outputs: markdown, terminal view, offline viewer. |
| `skill.py` | Installs the Claude Code skill, a starter `keel.json` and the post-commit hook. |

## Graph format

Nodes have `id`, `kind`, `name`, `file`, `line`, `layer` (0 to 5) and, depending on the kind, `method`/`path`, `code`, `owners`, `tests`, `worst`. Edge kinds: `renders`, `calls`, `http`, `handles`, `depends`, `reads`, `writes`, `enqueues`, `runs`, `external`, `tests`. A new analyzer only needs to produce this shape.

## Viewer

`viewer/app.js` draws the graph with 3d-force-graph and three.js (bundled into `viewer/vendor.js` by `npm install`). Floors are fixed heights (3D, Game) or columns (2D). `viewer/system.js` draws the System view: the running parts as boxes, with a capacity estimate per box and suggested upgrades. All capacity numbers are estimates from the code's shape and are labelled as such.

## Testing

`tests/fixtures/sample_app` is a tiny shop: a FastAPI server, a React page and two tests, with known problems (a route without a sign-in check, a query in a loop, a call to an endpoint that does not exist). The suite maps it, and for change impact it builds a two-commit git repository from it.

### Simulating failures

Open System and choose the whole system, a feature or one endpoint. Click a box
or choose a handler or table. Set the outage share, assumed recovery and optional
recovery capacity, then choose **Simulate fix**. Click an exposed endpoint to inspect
its code. **Clear failure** returns to the capacity model.

The simulation uses static paths, including dependencies that may be conditional.
It applies the outage only to exposed traffic surviving baseline overload. The
recovered amount is limited to the smaller of assumed recovery times exposed
outage traffic and the specified spare capacity. Background-only paths count as
delays, separately from synchronous errors. Delayed rates count originating
requests, not individual jobs. Cross-feature dependencies outside the selected
scope appear separately and do not contribute to the selected traffic mix.
No scenario runs code, sends traffic, or predicts that a repair will succeed.
