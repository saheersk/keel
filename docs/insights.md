# Keel Insights

Install the architecture extra in your checkout and run the viewer locally.

```sh
npm ci
python -m pip install -e '.[architecture]'
keel analyze . --architecture --serve
```

Choose **Architecture → Insights** or open the generated map with
`?architecture&insight=Executive#Insights`. The other destinations are Topology, Review and Operations.

## v2.12 · Topology

Scores describe the evidence for an edge. Team confirmation or a lock snapshot gets 100, a direct declaration 90, inferred relationships 65 and unresolved or naming-based matches 35. They are ranking rules, not measured confidence probabilities. Inspect the files behind each relationship before acting.

Select a message stage to inspect the producer, channel, consumer or retry route. The diagram follows supported literal links, including CDC, Kafka and RabbitMQ. Paths are bounded to 16 resources and 500 paths. Keel does not infer message delivery guarantees.

SQL files with explicit transactions show steps in statement order. Opposite adjacent lock or update orders are candidates for review. A database planner may acquire locks in another order. Import a PostgreSQL wait snapshot with `--lock-snapshot` to see blocking sessions and cycles. See [architecture intelligence](architecture-intelligence.md).

### Compare deployments

Use a trusted unpacked chart without symlinks and a local Helm executable. Vendor dependencies first. Supply a different overlay file per environment or repeat the same name to layer values in order.

```sh
keel analyze . --helm-chart ./chart --namespace shop \
  --overlay staging=staging.yaml --overlay production=base.yaml \
  --overlay production=production.yaml --deployed production=snapshot.yaml --serve
```

Keel runs local Helm template rendering using release name `keel`. No cluster connection is required. The default values must render successfully. Use an export with matching names, namespace and scope, split into YAML documents. The comparison covers Services, Deployments, StatefulSets, DaemonSets and Jobs. Differences in generated names, defaults or admission-controller changes can appear as drift. Keel shows field names and selector relationships, excluding raw environment values and container settings from this comparison. Source maps can still contain sensitive code. Keep private outputs local.

Select a workload to model loss of all its replicas. Keel identifies matching services that have no other mapped workload. This does not check live readiness, network policies or failover.

## v2.13 · Review

```sh
keel analyze . --architecture --base main --serve
```

Compare watched journeys, candidate write targets and test recommendations. Both revisions use the current watch list. The review includes introduced and cleared architecture findings, contract checks and local Codex or Claude prompts. Review the text before sending it to an agent. Keel does not invoke one. Rebuild using the same base after the fix. The existing [pull request action](../action.yml) includes the review in its summary when installed for pull requests. Repositories must opt in.

## v2.14 · Operations

```sh
keel analyze . --architecture --telemetry traces.json --window-seconds 300 --calibration points.json --serve
keel watch . --architecture --otlp-port 4318
```

See [telemetry and calibration formats](../README.md#activity-history-and-infrastructure-costs). For live traffic the local collector receives OTLP HTTP JSON. Database timings require a client span with a supported operation, table identifier, and start and end timestamps. A unique parent chain must lead to a server span in the same export. Keel does not store raw query text. Failed requests and database errors may coincide without a causal relationship. Replay uses recorded server start times and keeps at most 20 failed traces with up to 50 requests each.

Use a complete unsampled window to compare average traffic with load tests for the same endpoint and environment. Interpolation stops outside measured rates. The recommended review threshold is 80% of the highest tested point at or below 1% failures. Monthly additional server costs come from `capacity.monthlyUSD.scale`. They exclude storage, egress and other charges.

## v2.15 · Executive

Add business assumptions to an existing watch entry in `keel.json`. These illustrative numbers are optional.

```json
{
  "watch": [{
    "name": "Checkout",
    "endpoint": "POST /api/orders/checkout",
    "critical": true,
    "targetSuccessPct": 99,
    "valueUSD": 60,
    "lossFraction": 0.25
  }]
}
```

```sh
keel analyze . --executive brief.md --history HEAD~2 HEAD~1 --telemetry traces.json --serve
```

Select a scorecard to drill into journeys, dependencies or prioritized debt. Priorities use critical reach, severity and total reach. Trends compare findings per 100 units. The browser downloads a text brief, and the CLI produces Markdown. Success is the share of matched requests without an error. Estimated exposure uses failed requests × value per request × assumed loss fraction. Four failures in the example imply USD 60 of potential exposure. This is neither an accounting result nor a unique-customer count. Missing inputs leave estimates unavailable.

## Reproduce the benchmarks

`python bench/architecture.py --check` scores 111 labeled relationships across the original fixtures and pinned applications. `python bench/compose.py` separately reads one pinned public Compose manifest per repository, caching in the ignored bench directory. It compares the exact dependency pairs with an inventory extracted from the same source declarations. This is a parser regression check on 84 declarations from 20 repositories. It does not independently verify live application behavior or overall mapping accuracy.
