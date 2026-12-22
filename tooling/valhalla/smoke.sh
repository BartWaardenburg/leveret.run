#!/usr/bin/env bash
# Sends one route leg in Amsterdam and one height call to a Valhalla server.
# The script prints the HTTP status and the time of each call.
# Run it against a local container (`docker run -p 8002:8002 <tag>`) or a deployed server.
# Usage: tooling/valhalla/smoke.sh <base-url> [runs]
# Example: tooling/valhalla/smoke.sh http://localhost:8002 5
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Usage: $0 <base-url> [runs]" >&2
  exit 64
fi
readonly base_url="${1%/}"
readonly runs="${2:-1}"

if [[ ! "$runs" =~ ^[1-9][0-9]*$ ]]; then
  echo "The run count must be a positive integer." >&2
  exit 64
fi

# Vondelpark to Rijksmuseum: one of the legs in apps/api/test/routing.test.ts.
readonly route_body='{"locations":[{"lat":52.3615,"lon":4.8785},{"lat":52.3600,"lon":4.8852}],"costing":"pedestrian","shape_format":"polyline6","directions_type":"none"}'
readonly height_body='{"range":true,"shape":[{"lat":52.3615,"lon":4.8785},{"lat":52.3600,"lon":4.8852}]}'

call() {
  local path="$1" body="$2"
  curl --silent --show-error --output /dev/null \
    --write-out '%{http_code} %{time_total}' \
    --header 'Content-Type: application/json' \
    --data "$body" "$base_url$path"
}

failed=0
for ((run = 1; run <= runs; run++)); do
  for check in "/route" "/height"; do
    if [[ "$check" == "/route" ]]; then body="$route_body"; else body="$height_body"; fi
    read -r status seconds <<<"$(call "$check" "$body")"
    echo "run $run $check status $status time ${seconds}s"
    if [[ "$status" != "200" ]]; then failed=1; fi
  done
done
exit "$failed"
