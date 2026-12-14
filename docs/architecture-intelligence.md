# Architecture intelligence

The explorer connects repository, contract, schema, messaging and deployment evidence.
It is opt-in and part of the Community edition. Run from the Keel checkout in an isolated Python environment.

```sh
npm ci
python -m pip install -e '.[architecture]'
f=tests/fixtures/topology
python -m keel analyze "$f/orders" "$f/dispatch" --architecture \
  --lock-snapshot "$f/locks.json" --schema-catalog "$f/catalog.json" --out maps/topology --serve
```

Use the **Brief → Explore architecture** button or open the workspace menu and select **Architecture**.
Append `?architecture#Schema` to a generated map URL for a direct link.
For real projects, pass your repository paths and omit the sample snapshot.
The architecture section of graph.json stores resources, links, evidence, findings, team corrections and paths that could not be fully processed.
The Markdown report summarizes the inventory and lists each finding with its id.

## Verify a complete feature

1. In Schema, choose **View all relationships**. Focus a table to highlight its links. Foreign key arrows run from referencing columns to referenced columns. Query join direction follows the written predicate.
2. Select public.orders. Compare the declared customer key with the join in the SQL file.
3. Follow Order changes → shop.public.orders → handleOrders. The database connector uses an inferred default topic. A shared name is a candidate match across repositories.
4. Follow invoices → issueInvoice. Use Open source on a linked code unit to inspect its implementation.
5. In Locks, compare a static FOR UPDATE request with the example waiting session. Only the snapshot claims an observed wait.
6. Review the Contracts and Infrastructure sections. Trace a service selector to its target or a Compose build to its Dockerfile.
7. Select public.audit_log. Migration V10 dropped it after V2 created it; Keel reads V2 before V10.
8. Select public.payments. Its foreign key has no index, and the database export does not contain the table.
9. In Messaging, select payments.DLT. The dead-letter topic follows the payments naming convention and nothing reads it.
10. Open **Portfolio** for every finding, and the Organization link that the team confirmed in `orders/keel.json`.

## Findings

Findings are candidates for review, never verdicts. Each one keeps the file and evidence it came from.

| Finding | Raised when |
|---|---|
| Foreign key without index | No primary key, unique constraint or index starts with the foreign key columns. PostgreSQL does not create one, so deletes and key updates on the parent scan the child table. |
| Dead-letter never read | A dead-letter topic or queue receives messages and no mapped code consumes it. |
| No consumer / No publisher | A channel has only one side in the mapped repositories. The other side may live in a repository you did not include. |
| Only in database / Not in database export | The `--schema-catalog` export and source disagree on a table or column. |

A foreign key is one-to-one when its columns match a primary key or unique constraint, otherwise many-to-one.
SQL files are read in natural order (`V2` before `V10`); `ALTER TABLE ... DROP COLUMN`, `RENAME COLUMN`, `RENAME TO`,
`DROP TABLE` and `DROP INDEX` apply in that order. Alembic `create_index` and `create_unique_constraint` add keys;
Alembic revision order is not resolved, so Alembic drops are not applied.

## Database export

`--schema-catalog` compares source with a read-only export of the deployed columns. Run this in a read-only session
and save the rows as a JSON array. Add `"repo"` to each row when you map several repositories.

```sql
SELECT table_schema || '.' || table_name AS "table", column_name AS "column", data_type AS "type"
FROM information_schema.columns
WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1, ordinal_position;
```

```json
[{"repo": "orders", "table": "public.orders", "column": "id", "type": "bigint"}]
```

Unqualified table names in source are compared as `public.<name>`. Types are shown but not compared.

## Team corrections

Correct the map in the repository's `keel.json` instead of changing code. Names match the resource names shown in the
explorer; `kind` is optional. Rules that match nothing are listed in Portfolio and the report.

```json
{"architecture": {
  "confirm": [{"from": "dispatch", "to": "orders", "kind": "Cross-repository"}],
  "ignore": [{"from": "billing", "to": "billing.DLQ"}, "No publisher:-:payments"]
}}
```

`confirm` marks a link "Confirmed by team". `ignore` removes a link, or hides a finding by the id shown in Portfolio
and the report.

## Evidence and boundaries

| Area | Supported in this preview | What remains unknown |
|---|---|---|
| Organization | Multiple local repositories, existing cross-repo code edges, shared channel names and contract candidates | Cluster identity, production exposure, owners and permission boundaries |
| PostgreSQL | CREATE TABLE, ALTER foreign keys, unique constraints, indexes, SQL migrations in file order, explicit qualified equality joins and row lock clauses, SQLAlchemy fields, keys and helper factories, Alembic indexes, comparison with a supplied catalog export | Search path, dynamic SQL, type compatibility, Alembic revision order and locks outside supplied evidence |
| Messaging | Common literal Kafka and RabbitMQ calls, consumer groups, dead-letter exchanges and dead-letter or retry naming, Python exchange bindings, Debezium table lists, snapshot mode and candidate default PostgreSQL topics | Exact broker identity, delivery guarantees, lag, transformed topic names and dynamic bindings |
| Contracts | OpenAPI method/path matches, GraphQL root fields and operation documents, proto service signatures, common tRPC patterns | Compatibility, dynamic routing, generated clients, full type resolution and field-level runtime usage |
| Infrastructure | Dockerfile stages, Compose dependencies and builds, Kubernetes resources and selector candidates, Terraform resource references within a file, Ansible play roles | Rendered overlays, effective resource limits, module expansion, actual deployments and drift |

The topology is separate from test reach and the main call graph. Matching a resource does not increase measured coverage.
A resource count is an inventory, never a production health rating. No connection to a database, cluster or broker is needed.
The analyzer skips legacy, vendor, generated and test directories, symlinks and excluded paths. Files over 2 MB and parse failures appear in the skipped list.
Do not include sensitive repositories in public maps. The standard map includes source, and names, paths, schemas and channel names can be sensitive.
Use trusted local input. A static map can include references to retired resources and multiple deployment environments.
An architecture analysis with --head reads that revision. --base compares the normal code map only. Snapshot evidence is external to those revisions.

## Optional PostgreSQL wait snapshot

Supply a local JSON array to --lock-snapshot. Use the repository directory name, exact table identifier, positive session IDs and nonnegative integer milliseconds.

```json
[{"repo":"orders","table":"public.orders","waiting_pid":101,"blocking_pid":202,"wait_ms":830}]
```

Use an approved monitoring export. Leave out credentials, query text, customers and connection strings. A wait is one observation. It does not establish a deadlock, cause or outage.

## Proposed delivery order

| Milestone | Priority | Deliverable | Acceptance check |
|---|---|---|---|
| 2.7 | P0 | Evidence and organization graph | Benchmark each supported edge type. Show both precision and recall. Every inferred edge has a reason and an unresolved state. |
| 2.8 (delivered in part) | P0 | Schema and event lineage | Reconcile read-only catalog exports with migrations, indexes, uniqueness and cardinality. Distinguish broker, environment, consumer group, dead-letter route, retry and CDC snapshot versus stream. |
| 2.9 | P0 | Contract changes and PR impact | Compare OpenAPI, GraphQL, protobuf and tRPC types. A removed field must identify known consumers and tests, with unknown consumers shown explicitly. |
| 3.0 | P0 | Deployment and ownership | Connect service → image digest → deployment → environment → owner. Resolve Terraform modules, rendered Kubernetes manifests and Ansible role dependencies. Keep dev and production distinct. |
| 3.1 | P1 | Operational evidence | Correlate lock waits, queue backlog, CDC lag and deployment events with customer journeys. Include timestamps, freshness and sampling limits. |
| 3.2 | P1 | Business and planning | Rank affected journeys by criticality, evidence and owner. Show recovery and cost scenarios only with user-supplied inputs. |

For a readiness scorecard, report visibility by category before calculating a score. Use declared service count as a denominator for mapped builds, deployed revisions and assigned owners. Report missing inventory as unknown. Expose the exact numerator, denominator, scope and evidence for each percentage. Keep visibility, reliability and cost separate.

Language expansion is deferred until these integrations are benchmarked on representative repositories and teams can correct a false relationship without changing application code.
