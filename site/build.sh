#!/usr/bin/env bash
# Run from a clean release checkout with Helm on PATH after npm ci and pip install -e '.[architecture]'.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone -q . "$tmp/keel"
repo="$tmp/keel"
sample="$repo/tests/fixtures/topology"
python -m keel analyze "$repo/examples/shop" --architecture --telemetry "$repo/site/checkout-trace.json" --portable --out site/demo --quiet
python - <<'SAMPLE'
import json
from pathlib import Path
from keel import site

out = Path("site/demo")
graph = json.loads((out / "graph.json").read_text())
graph["meta"]["example"] = True
site.write(graph, out)
SAMPLE
python -m keel analyze "$sample/orders" "$sample/dispatch" --architecture --lock-snapshot "$sample/locks.json" \
    --schema-catalog "$sample/catalog.json" --portable --out site/topology --quiet
python -m keel analyze "$repo" --portable --out site/keel-map --quiet
PYTHONPATH=".:${PYTHONPATH:-}" python site/insights_sample.py
echo "Built the shop, portfolio and Keel maps."
