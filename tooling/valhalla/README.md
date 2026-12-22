# Valhalla router

The route builder snaps each leg of a drawn route to paths through a Valhalla server. This folder holds the manual steps that build, test and publish the Valhalla image for the Netherlands. CI never builds or pulls the image.

## How the API finds a router

The API reads `VALHALLA_URL` (`apps/api/src/routing/config.ts`).

- `VALHALLA_URL` set: the API sends `/route`, `/height` and `/status` calls to that server.
- `VALHALLA_URL` empty: the API uses the direct router. It draws straight legs and a synthetic elevation profile. `GET /routes/router` then reports `available: false`, and the web shows the "Route service down" state.

Local development, CI and `pnpm test:stack` need no Docker and no router.

A Cloudflare Container that runs this image is not part of the Worker yet. See the spike result in [ADR 0007](../../docs/architecture/decisions/0007-maps-and-routes.md).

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

The script pushes the image to the Cloudflare managed registry with `cf containers push`. It prints the registry reference as `VALHALLA_IMAGE=<reference>`. The Worker does not read `VALHALLA_IMAGE` yet: the container wrapper is a follow-up.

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
| Extract date | Not built yet. |
| Image size | Not measured. |
| Memory at rest | Not measured. |
| Cold start | Not measured. |
| Warm leg (`/route`) | Not measured. |
| Height call (`/height`) | Not measured. |
