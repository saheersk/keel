#!/usr/bin/env bash
# Run from a clean release checkout after npm ci and pip install -e '.[architecture]'.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone -q . "$tmp/keel"
repo="$tmp/keel"
sample="$repo/tests/fixtures/topology"
python -m keel analyze "$repo/examples/shop" --architecture --portable --out site/demo --quiet
python -m keel analyze "$sample/orders" "$sample/dispatch" --architecture --lock-snapshot "$sample/locks.json" \
    --schema-catalog "$sample/catalog.json" --portable --out site/topology --quiet
python -m keel analyze "$repo" --portable --out site/keel-map --quiet
echo "Built the shop, portfolio and Keel maps."
