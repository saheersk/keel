---
name: keel
description: Use Keel to trace a repository’s request flows, review branch impact, explain test gaps and findings, simulate dependency outages, or correct an inferred code map.
---

# keel

keel reads the code (it never runs it) and writes a map: `graph.json` (every unit, link, test, issue), `REPORT.md` (plain-English brief + issues + coverage) and a 3D viewer (`index.html`).

Run from the repository root. Keep generated maps local because they can include source code. If the CLI is unavailable, use the installed Keel environment or explain the missing prerequisite.

```bash
{{KEEL}} analyze . --out .keel --report .keel/REPORT.md --quiet
```

- Compare a change: add `--base main` (working tree vs main) or `--base A --head B` (a commit range).
- Measured coverage: run the tests with coverage (`coverage run -m pytest && coverage json`), then add `--coverage coverage.json`.
- Terminal view of the current change and its breaking points: `{{KEEL}} status` (`--all` for the whole system, `--commit <sha>` for one commit). Use it before telling the user a change is done.
- Open the viewer: add `--serve` (serves `.keel` on http://127.0.0.1:7357), or open `.keel/index.html`. A unit can be deep-linked as `index.html#<node id>`.

Read `.keel/REPORT.md` first; go to `.keel/graph.json` for detail. In `graph.json`:
`nodes[]` (`id`, `kind`: page/component/hook/function/endpoint/handler/service/job/table/external/test, `file`, `line`, `code`, `doc`, `tests`, `testedBy`, `issues`, `owners`), `edges[]` (`source`, `target`, `kind`: http/calls/renders/handles/depends/reads/writes/enqueues/runs/external/tests, `line` = where the call happens), `findings[]` (`category`, `severity`, `title`, `plain`, `tech`, `fix`, `file`, `line`), `coverage`, `brief`, `diff`.

## The one rule about changing things

**When the map is wrong, correct `keel.json`, never the source code.** The map is a view of the code; bending code to fit the view is always wrong. In `keel.json` (repo root) you may:

| map problem | fix in keel.json |
|---|---|
| endpoint flagged "no sign-in check" but it is public on purpose | add it to `publicEndpoints` (e.g. `"GET /api/health"`) |
| a finding is not a real problem | add its `id` (or a whole `rule`) to `ignore` |
| a link is missing / wrong (dynamic dispatch, DI, events) | `edges.add` / `edges.remove` with node ids from graph.json |
| code shown as dead but used from outside (CLI, cron, webhook) | add the node id to `entrypoints` |
| folders that should not be on the map | `exclude` (path prefixes) |
| a rule is too noisy for this team | `rules`: `{"rule.id": "off"}` or `{"rule.id": {"severity": "low"}}` |
| the team wants its own check / category | `customRules` (regex over each unit's code, any `category` name) |
| context people should see on a unit | `notes`: `{"<node id>": "text"}` |
| flows the team cares about most | `watch`: `[{"name": "...", "endpoint": "POST /api/..."}]` |
| layout of the viewer | `ui`: `{"defaultTab": "issues", "hideTabs": ["people"], "tabOrder": ["brief", "issues", "flows"]}` |

Re-run keel after editing and confirm the correction took. Only change source code when the user asks to fix a real issue in the product.

## Playbooks

**"How does X work?" / "what happens when someone clicks Y?"** Find the endpoint or screen in graph.json, follow `edges` downstream sorted by `line` (that is the order the code runs), and explain step by step: screen → API → handler → checks (`depends`) → services → tables read/written → jobs/outside services. Quote `file:line`. Offer the viewer link `.keel/index.html#<id>` → "Walk through".

**"What does my change affect?"** Run with `--base <main branch>`. Use the "Change impact" section: the per-change blast-radius table tells which edited function is responsible for the wide reach. Recommend testing those flows first.

**"Where are we missing tests?"** Use `coverage.untestedEndpoints` (already sorted riskiest first: what they write, which outside services they call, which screens use them). Offer to write tests for the top ones following the existing test suite's patterns. Static reach means "a test may reach it", not "every branch is checked"; say so, and suggest measured coverage if they want certainty.

**"Is anything risky / slow / messy?"** Use `findings`, grouped by category. Lead with the `plain` text for non-engineers, then `tech` and `fix` for engineers. Ignore `scope: "dev"` unless asked. When fixing one, make the smallest safe change and add a test.

**"Can this handle more users?" / scale review.** Static analysis cannot give a true requests-per-second number, so never invent one. Instead:
1. From the map, list what limits scale, per watched or busiest flow: queries inside loops (`performance.query-in-loop`), unbounded lists, outside services called inside a request (`external` edges from handlers), slow work done in the request instead of a `job`, tables written by many flows (contention), polling from screens.
2. Ask for (or assume and say so) today's traffic, expected growth, and the hosting setup.
3. Give **2-3 options, cheapest first**, each with: what changes, effort, what it buys, and the signal that says it is time (e.g. "p95 of `GET /projects` above 500 ms at peak", "DB CPU above 70%"). Typical ladder: (a) fix the hot spots in code (batch queries, pagination, caching, move slow work to jobs); (b) scale the platform (more app instances, read replica, connection pooling, CDN, queue workers); (c) re-architect only the part that needs it (split the busiest flow into its own service, event-driven work, separate data store). Do not recommend microservices before (a) and (b) are exhausted.
4. Offer a load test for the top flows (k6 or Locust) so the next answer can use real numbers.

**"The map is wrong."** Find the cause (dynamic call, decorator, framework magic, generated code), then fix it in `keel.json` as in the table above. If it is a gap in keel itself, say so plainly.


**Dependency outages.** In System, select the relevant feature and component. Compare the same traffic and server profile before and after recovery. Report the assumed outage share, spare capacity and recovery rate. Separate immediate errors, background delays and baseline overload. Verify inferred dependencies against source before recommending a repair. Never send traffic or modify infrastructure as part of a simulation.
