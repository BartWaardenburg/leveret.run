#!/usr/bin/env bash
# Builds the map files of Leveret for the Netherlands in one directory:
# - `leveret.pmtiles`: the Protomaps basemap of the given build date, cut to
#   the Netherlands box, zoom 0 to 15;
# - `fonts/<fontstack>/<range>.pbf`: the glyph files of the map labels.
# A maintainer runs this script by hand. CI never runs it.
# Usage: tooling/maps/build-netherlands.sh <build-date> <out-dir>
# Example: tooling/maps/build-netherlands.sh 20261221 /tmp/leveret-maps
set -euo pipefail

# The go-pmtiles release that this script expects.
readonly PMTILES_VERSION="1.31.2"
# West, south, east, north of the Netherlands with a margin, in degrees.
readonly BBOX="3.2,50.7,7.3,53.6"
# The highest zoom of the archive. `MAP_MAX_TILE_ZOOM` in packages/tokens/src/mapStyle.ts matches it.
readonly MAX_ZOOM="15"
# The glyph source: the fonts folder of protomaps/basemaps-assets (SIL Open Font License).
readonly FONTS_URL="https://raw.githubusercontent.com/protomaps/basemaps-assets/main/fonts"
# The font stacks and ranges of `MAP_FONTS` and `MAP_GLYPH_RANGES` in packages/tokens/src/mapStyle.ts.
readonly FONT_STACKS=("Noto Sans Regular" "Noto Sans Italic" "Noto Sans Medium")
readonly GLYPH_RANGES=("0-255" "256-511" "8192-8447")

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <build-date> <out-dir>" >&2
  exit 64
fi
readonly build_date="$1"
readonly out_dir="$2"

if [[ ! "$build_date" =~ ^[0-9]{8}$ ]]; then
  echo "The build date must have the form YYYYMMDD, as on https://maps.protomaps.com/builds/." >&2
  exit 64
fi

if ! command -v pmtiles >/dev/null 2>&1; then
  echo "Install go-pmtiles ${PMTILES_VERSION}: https://github.com/protomaps/go-pmtiles/releases" >&2
  exit 69
fi
installed="$(pmtiles version 2>/dev/null | head -n 1 || true)"
if [[ "$installed" != *"$PMTILES_VERSION"* ]]; then
  echo "Expected go-pmtiles ${PMTILES_VERSION}, found: ${installed:-unknown}" >&2
  exit 69
fi

mkdir -p "$out_dir/fonts"

pmtiles extract "https://build.protomaps.com/${build_date}.pmtiles" "$out_dir/leveret.pmtiles" \
  --bbox="$BBOX" --maxzoom="$MAX_ZOOM"
pmtiles verify "$out_dir/leveret.pmtiles"

for stack in "${FONT_STACKS[@]}"; do
  mkdir -p "$out_dir/fonts/$stack"
  encoded="${stack// /%20}"
  for range in "${GLYPH_RANGES[@]}"; do
    curl --fail --silent --show-error --location \
      --output "$out_dir/fonts/$stack/$range.pbf" \
      "$FONTS_URL/$encoded/$range.pbf"
  done
done

pmtiles show "$out_dir/leveret.pmtiles"
echo "Wrote $out_dir/leveret.pmtiles and $out_dir/fonts. Upload them as tooling/maps/README.md describes."
