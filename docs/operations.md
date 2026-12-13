# Keel 2.0 operations guide

## Watch requests

Run `keel watch . --otlp-port 4318` and send OTLP/HTTP JSON to
`http://127.0.0.1:4318/v1/traces`. Use an exporter on the same machine.
The receiver accepts uncompressed JSON up to 2 MB per request. Only server
spans with an HTTP method, route template, start and end times, and status
code or error flag contribute to Activity. Repeated route templates across
services require a matching service name. Check the skipped count.

Activity groups failures by route and status, including 4xx responses.
Open a failed trace to see matched server calls in start order and inspect
a route's Load tab. This timeline cannot establish root cause. The window
holds up to five minutes and 10,000 spans. The viewer shows up to 20
failed traces and 50 steps per trace. Sampling, missing spans and overflow
can distort the results. The receiver uses memory and writes route summaries
and relative timings to the local map. Keep these files private. For logs,
use `--telemetry requests.jsonl` instead.

## Review a change

Run `keel analyze . --base main --serve` and open Brief to check how many
APIs have a static caller. Ambiguous matches stay unresolved. Activity
counts actual observed requests separately. The existing GitHub Action
also lists affected screens, APIs lacking tests, suggested reviewers from
file history and new performance warnings. Reviewers are suggestions only.

## Use Health with a team

Select a category to filter product findings. Scores count mapped file-backed
units excluding test nodes and removed units. They reflect static checks
and their blind spots. API test reach measures a link to a test, not its
assertions. Request success is based on matched traffic only.

Click a finding for source and repair guidance. Enter a team or name, choose
Open, In progress or Review, and download keel-actions.json before a reload.
Place it in the project root. Share via a reviewed change to that file.
Re-analyze after a fix. Findings missing on the next scan are listed for
manual verification. Check for exclusions, moved functions and parse errors
before archiving. Download again to persist the decision. Concurrent edits
require merging the JSON by fingerprint.

## Compare measured and estimated load

```sh
keel analyze . --infra workloads.yaml --calibration load.json --serve
```

Both inputs are optional. Compose services and Kubernetes Deployment or
StatefulSet containers with CPU limits become selectable server profiles.
Use a multi-document YAML file for several workloads. Each group uses total
CPU across replicas, estimates workers from CPU and displays the memory
limit per replica. Keel does not model memory exhaustion or detect the
workload handling a route automatically. Check database, timeout and thread
settings before comparing options. No cluster credentials are needed.

Use the endpoint ID from graph.json and a profile key such as prod or
infra/orders/api. Example synthetic load.json for the shop demo follows.

```json
[
  {"id":"ep:POST /api/orders/checkout","profile":"prod","rps":10,"p95":100,"failureRate":0},
  {"id":"ep:POST /api/orders/checkout","profile":"prod","rps":90,"p95":300,"failureRate":0.1}
]
```

Use at least two distinct, steady traffic levels per endpoint and profile
from the same deployment. Supply p95 in milliseconds and the failed
fraction from 0 to 1. In Load, 50 requests per second in this example
gives a linearly interpolated 200 ms and 5% failures. Exact sample rates
use measured values. Changing profile parameters or leaving the sample
range restores the static model. Verify against a separate load run before
making capacity decisions. System-wide failures, bottlenecks and upgrade
comparisons still use the static model.
