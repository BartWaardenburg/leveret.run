# Valhalla router

The route builder snaps each leg of a drawn route to paths through a Valhalla server. This folder holds the manual steps that build, test and publish the Valhalla image for the Netherlands. CI never builds or pulls the image.

## How the API finds a router

The API reads `VALHALLA_URL` and `VALHALLA_IMAGE` (`apps/api/src/routing/config.ts`).

- `VALHALLA_URL` set: the API sends `/route`, `/height` and `/status` calls directly to that HTTP server.
- `VALHALLA_IMAGE` set (with `VALHALLA_URL` empty): the API binds `ValhallaRouter` (`apps/api/src/ValhallaRouter.ts`), a Durable Object backed by a Cloudflare Container (`standard-1`, `WEUR`, 5-minute idle sleep) running that image. Opening the route builder calls `GET /routes/router` (`/status`), which intentionally warms the sleeping container before waypoint clicks.
- Both empty: the API declares no container and uses the direct router. It draws straight legs and a synthetic elevation profile. `GET /routes/router` then reports `configured: false, state: "unconfigured"`, and the web shows the "Route service unavailable" state.

Local development, CI and `pnpm test:stack` need no Docker and no router.

## Build

Requirements: Docker with buildx, and about 10 GB of free disk space for the build stage.

```bash
tooling/valhalla/build-graph.sh leveret-valhalla:20261222
```

The build does these steps (`Dockerfile`):

1. It downloads `netherlands-latest.osm.pbf` from Geofabrik (about 1.3 GB).
2. It writes `valhalla.json` with `valhalla_build_config`, with the tile extract and the elevation folder.
3. It downloads the elevation tiles for the box `3.2,50.7,7.3,53.6` with `valhalla_build_elevation`.
4. It builds the routing graph with `valhalla_build_tiles` and packs it with `valhalla_build_extract`.
5. The run stage keeps `valhalla.json`, `valhalla_tiles.tar` and the elevation folder. `valhalla_service` listens on port 8002 with 2 threads.

The script prints the image size and the build time.

## Test

```bash
docker run --rm -p 8002:8002 leveret-valhalla:20261222
tooling/valhalla/smoke.sh http://localhost:8002 5
```

`smoke.sh` sends one leg in Amsterdam to `/route` and one `/height` call. It prints the HTTP status and the time of each call, for each run. It exits with a non-zero status when a call does not give `200`. Run it against a deployed server with the same command and the URL of that server.

To use the local server in development, set `VALHALLA_URL=http://localhost:8002` in `.env`.

## Publish

```bash
tooling/valhalla/publish.sh leveret-valhalla:20261222
```

The script pushes the image to the Cloudflare managed registry with `cf containers push` and prints `VALHALLA_IMAGE=<reference>`. Setting `VALHALLA_IMAGE` during `alchemy deploy` (either to that registry reference or to a local `linux/amd64` tag, which Alchemy publishes to `leveret-valhalla`) binds `ValhallaRouter` and `ValhallaContainer`.

## Data sources

| Source | Use | Licence |
| --- | --- | --- |
| OpenStreetMap extract of the Netherlands, <https://download.geofabrik.de/europe/netherlands.html> | Routing graph | Open Database License (ODbL) 1.0. Attribution: © OpenStreetMap contributors. |
| Terrain tiles on AWS (Skadi format), <https://registry.opendata.aws/terrain-tiles/> | Elevation of `/route` and `/height` | Mixed open sources. Attribution list: <https://github.com/tilezen/joerd/blob/master/docs/attribution.md>. |
| Valhalla `ghcr.io/valhalla/valhalla:3.9.3`, <https://github.com/valhalla/valhalla> | Router software | MIT License |

## Record

The pass limits of ADR 0007 spike 1 are: image below 8 GB, cold start below 20 s, warm leg below 300 ms. Write each number with the run count and the spread.

| Field | Value |
| --- | --- |
| Extract date | 2026-12-30 (`leveret-valhalla:20261230`, `linux/amd64`, built on Apple Silicon with `--platform=$BUILDPLATFORM` in 221 s) |
| Image size | 1 633 MiB (1 712 494 976 bytes, 228 tiles + Skadi elevation) |
| Memory at rest | 64.4 MiB at rest, 103.2 MiB after 5 smoke runs and one Veluwe trail leg |
| Cold start | 1.96 s (1 run, container start to `/status` HTTP 200 under amd64 emulation on Mac) |
| Warm leg (`/route`) | 5.6 to 8.3 ms across runs 2 to 5 (first uncached hit 75.4 ms; 5 runs) |
| Height call (`/height`) | 1.5 to 2.4 ms across runs 2 to 5 (first uncached hit 46.1 ms; 5 runs) |
