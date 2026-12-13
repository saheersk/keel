#!/usr/bin/env bash
# Build the two live maps the landing page links to. Run from the repo root after `npm install && pip install -e .`
set -euo pipefail
tmp=$(mktemp -d)
git clone -q . "$tmp/keel"                      # a clean copy, so the map is named "keel" and holds no local paths
keel analyze examples/shop --portable --out site/demo --quiet
keel analyze "$tmp/keel" --portable --out site/keel-map --quiet
rm -rf "$tmp"
echo "built site/demo and site/keel-map; deploy the site/ folder as a static site"
