#!/usr/bin/env bash
# Pushes a local Valhalla image to the Cloudflare managed registry.
# The script prints the image reference for `VALHALLA_IMAGE`.
# A maintainer runs this script by hand. CI never runs it.
# Usage: tooling/valhalla/publish.sh <tag>
# Example: tooling/valhalla/publish.sh leveret-valhalla:20261222
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <tag>" >&2
  exit 64
fi
readonly tag="$1"

if ! docker image inspect "$tag" >/dev/null 2>&1; then
  echo "The local image $tag does not exist. Run tooling/valhalla/build-graph.sh $tag first." >&2
  exit 66
fi

# The Cloudflare CLI prints the registry reference of the pushed image.
output="$(npx cf containers push --tag "$tag" 2>&1 | tee /dev/stderr)"

reference="$(grep -Eo 'registry\.cloudflare\.com/[^[:space:]]+' <<<"$output" | tail -n 1 || true)"
if [[ -z "$reference" ]]; then
  echo "The push output holds no registry reference. Read the output above." >&2
  exit 70
fi
echo "VALHALLA_IMAGE=$reference"
