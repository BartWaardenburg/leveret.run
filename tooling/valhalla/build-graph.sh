#!/usr/bin/env bash
# Builds the Valhalla image of Leveret for linux/amd64 and prints its size.
# The build downloads the Netherlands extract (about 1.3 GB) and the elevation tiles.
# A maintainer runs this script by hand. CI never runs it.
# Usage: tooling/valhalla/build-graph.sh [tag]
# Example: tooling/valhalla/build-graph.sh leveret-valhalla:20261222
set -euo pipefail

readonly tag="${1:-leveret-valhalla:local}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly here

if ! command -v docker >/dev/null 2>&1; then
  echo "Install Docker with buildx to build the image." >&2
  exit 69
fi

started="$(date +%s)"
docker buildx build --platform linux/amd64 --load --tag "$tag" "$here"
finished="$(date +%s)"

bytes="$(docker image inspect --format '{{.Size}}' "$tag")"
echo "Image: $tag"
echo "Size: $((bytes / 1024 / 1024)) MiB ($bytes bytes)"
echo "Build time: $((finished - started)) s"
