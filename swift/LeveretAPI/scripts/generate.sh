#!/bin/sh
# Writes the Swift types and client of LeveretAPI from packages/contract/openapi.json.
#
#   scripts/generate.sh          writes Sources/LeveretAPI/Generated
#   scripts/generate.sh --check  fails when Sources/LeveretAPI/Generated differs from the output
#
# The generator version is pinned in Tools/Package.swift and Tools/Package.resolved.
set -eu

package_dir="$(cd "$(dirname "$0")/.." && pwd)"
repo_dir="$(cd "$package_dir/../.." && pwd)"
document="$repo_dir/packages/contract/openapi.json"
config="$package_dir/openapi-generator-config.yaml"
generated="$package_dir/Sources/LeveretAPI/Generated"

mode="write"
if [ "${1:-}" = "--check" ]; then
  mode="check"
fi

output="$(mktemp -d)"
trap 'rm -rf "$output"' EXIT

swift build --package-path "$package_dir/Tools" --product swift-openapi-generator >&2
generator="$(swift build --package-path "$package_dir/Tools" --show-bin-path)/swift-openapi-generator"

"$generator" generate "$document" --config "$config" --output-directory "$output" >&2

if [ "$mode" = "check" ]; then
  if ! diff -r "$generated" "$output"; then
    echo "error: swift/LeveretAPI/Sources/LeveretAPI/Generated is older than packages/contract/openapi.json. Run swift/LeveretAPI/scripts/generate.sh and commit the result." >&2
    exit 1
  fi
  echo "swift/LeveretAPI/Sources/LeveretAPI/Generated matches packages/contract/openapi.json."
  exit 0
fi

mkdir -p "$generated"
rm -f "$generated"/*.swift
cp "$output"/*.swift "$generated"/
echo "Wrote swift/LeveretAPI/Sources/LeveretAPI/Generated."
