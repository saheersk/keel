# Roadmap

What exists today is the **static map**: it reads code and history. The next three pieces turn it into a living view of the system. Each builds on the graph the map already produces, so nothing has to be thrown away.

## 1. Live mode: watch production flows (the next product)

The team picks the flows that matter in `keel.json` → `watch` (already supported: they are pinned in the viewer today). In live mode:

- **Ingest traces** from production via OpenTelemetry (an OTLP endpoint or an exporter file). Every span already carries the route and function names the map uses, so a trace lands on the same nodes.
- **Per watched flow:** requests per second, success rate, p50/p95 latency, shown on the hologram (flows pulse with traffic; failing nodes glow red at the exact function).
- **Failure buckets:** each failing request is grouped by *where* it failed (node) and *why* (exception type + message shape) into a bucket. Each bucket shows the first and last time, the count, an example trace walked step by step on the map, a plain-English explanation, and a "fix this" prompt for Claude Code with the stack, the code and the map context attached.
- **Alerts** when a bucket is new or growing, posted to Slack with a deep link to the node.

Design notes: keep it self-hostable (one container plus SQLite/Postgres), never ship request bodies by default, and redact by default.

## 2. Scale readiness per flow

The question: *at what traffic does each flow break, and what do we do about it?*

- **Load simulator (shipped):** the viewer's Load tab estimates, per endpoint, the requests per second where it starts failing and which resource gives out first, from the code's shape and server sizes in `keel.json → capacity`. It is clearly labelled an estimate.
- **Static score:** for each flow, count the scale risks the map already finds (queries in loops, unbounded lists, outside calls inside a request, slow work not moved to jobs, tables written by many flows, aggressive polling).
- **Measured capacity:** generate a load test (k6 or Locust) for the watched flows from the map, run it against staging, and record the knee of the curve (RPS where p95 or errors jump). With live mode, use real production traffic instead.
- **Recommendation ladder:** 2-3 options per flow, cheapest first, each with effort, what it buys, and the signal that says it is time:
  1. fix hot spots in code (batch queries, paginate, cache, move work to jobs);
  2. scale the platform (instances, read replica, pooling, CDN, more workers);
  3. re-architect only the part that needs it (split the busiest flow into a service, event-driven work, a separate store).

Estimates are always labelled as estimates; a measured number replaces the estimate as soon as one exists.

## 3. AI review, two ways

| | Claude Code skill (today) | Bring your own API key (planned) |
|---|---|---|
| Who | engineers already using Claude Code | CI, dashboards, non-engineers |
| Setup | `keel install-skill <repo>` | key in env (`ANTHROPIC_API_KEY` or another provider) |
| Cost | inside their existing Claude plan | pay per call; keel shows the estimate **before** running |
| What it sends | Claude reads the map and code locally | the compact map (brief, flows, findings, coverage), plus code only for the units asked about |

Why the map makes AI review cheap: on a mid-size product (two apps and an API, about 800 units) the full source is roughly **140k tokens**, while the compact map is about **6k tokens**. That is roughly 20× fewer tokens per review, because the model starts from the structure instead of rediscovering it. The estimate keel shows is `tokens in + expected tokens out` × the price of the model the team picks. Prices change, so they live in a small editable table rather than being hard-coded.

## Where a faster language would help

The analyzer maps an 800-unit repo in about 2 seconds and runs on a laptop or in CI, never on the product's servers, so Python is the right tool today. Live mode is different: it ingests traces continuously. That collector should be a small **Go** service (one binary, low memory, OTLP in, aggregates out), deployed apart from the product so it never competes with it for CPU.

## Smaller things

- Refactor the Python analyzer's deepest functions: keel flags them on itself (6 to 8 levels of nesting).

- More frameworks: Express/Nest/Next.js API routes, Django/Flask, Go (net/http, gin), Spring.
- Cross-repo maps: link services through HTTP clients, gRPC and queues.
- Time travel: a slider through git history to watch the architecture grow.
- GitHub Action: post `REPORT.md` on every PR with a link to the impact view.
- Package as `pip install keel` with the viewer bundled.
