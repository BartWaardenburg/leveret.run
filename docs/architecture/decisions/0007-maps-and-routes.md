# 0007: Maps, the route builder and elevation

Status: proposed, 2026-12-15. [0015](0015-phone-first.md) adds MapLibre Native on the phone.

Labels: "verified" is a fact from a source that this work read. "Measured" is a number from a command. "Inferred" follows from verified facts or comes from a secondary source. "Guess" has no source.

## Context

Leveret needs four things:

1. A map on the web, on the phone and on the watch.
2. A route builder: the runner clicks points, and the line follows the paths.
3. GPX import and export, with distance and an elevation profile.
4. The route line and the position on the watch, without a connection.

isagentready has no map code. The old Leveret app has a Planetiler pipeline that writes PMTiles to R2, and it uses MapLibre.

Facts that limit the design:

- MapLibre Native has no watchOS build (inferred, <https://github.com/maplibre/maplibre-native/issues/12>).
- SwiftUI `Map` and `MapPolyline` work on watchOS 10 and later. `MKTileOverlay` does not exist on watchOS, so an application cannot give its own tiles to MapKit there (measured from the Apple documentation data).
- An application cannot use the offline maps of Apple Maps (verified, <https://developer.apple.com/forums/thread/765857>).
- The terms of the hosted routing services do not allow permanent storage of a route. GraphHopper allows a temporary cache on the client only (verified, <https://www.graphhopper.com/terms/>). Stadia forbids a cache on a server (verified, <https://stadiamaps.com/terms-of-service/>).
- A route builder sends one routing request per leg (inferred from gpx.studio and BRouter-web).
- A Cloudflare Container has 12 GiB of memory and 20 GB of disk at most, and its disk is empty after each stop (verified, <https://developers.cloudflare.com/containers/platform-details/limits/>).

## Choices

### Map tiles: Protomaps PMTiles on R2

- One PMTiles file on R2, served by a Worker on a custom domain with range requests (verified method, <https://docs.protomaps.com/deploy/cloudflare>).
- The planet file is 140 GB (measured from the build list of 2026-12-15). On R2 that is about $2 per month at $0.015 per GB (inferred). A Netherlands extract is about 1 to 2 GB (inferred from one outside report) and stays in the free tier.
- Start with the Netherlands extract. The planet file is a later change of one file.
- Leveret owns the map style, so the map has the heath colours of the design system.
- Attribution: "OpenStreetMap" with a link, in a map corner on the web and the phone, and on the About screen of the watch (verified rule, <https://osmfoundation.org/wiki/Licence/Attribution_Guidelines>).

#### Tile endpoint and archive format (slice 7)

- The API Worker serves the tiles itself. It reads the archive from the `MapTiles` R2 bucket with range reads, through the `pmtiles` library. No separate tile Worker exists.
- The archive is one PMTiles v3 file under the key `leveret.pmtiles` (the `PMTILES_KEY` variable). It holds the Protomaps basemap layers of the Netherlands box `3.2,50.7,7.3,53.6`, zoom 0 to 15. `tooling/maps/` builds and uploads it.
- The glyph files of the labels are in the same bucket under `fonts/<fontstack>/<range>.pbf`.
- The routes are public and need no session. The tiles hold public OpenStreetMap data and no user data.

| Route | Answer |
| --- | --- |
| `GET /map/manifest` | The `MapManifest`: `available`, `labels`, `tileUrlTemplate`, the zooms, the bounds and the `tilesetId` (the R2 `etag` of the archive). `cache-control: public, max-age=300`. |
| `GET /map/places` | Searches `places.json` in `MapTiles` by `q` (2 to 64 trimmed characters), optional `near` (`<lon>,<lat>`), and optional `limit` (1 to 8, default 6). Folds case and diacritics, puts prefix matches before substring matches, then sorts by `rank` and distance to `near`. Answers 200 with an empty list when `places.json` is absent. `cache-control: public, max-age=300`. |
| `GET /tiles/:z/:x/:y.mvt` | 200 with the tile and an `etag` of the archive and the tile. 304 on a matching `if-none-match` (weak comparison, a list, or `*`). 204 for a tile that the archive does not hold, above the highest zoom, or without an archive. 400 for a bad coordinate. |
| `GET /tiles/fonts/:fontstack/:range.pbf` | 200 with the glyph file. 304 on a matching `if-none-match`. 404 when the file is absent. 400 for a font stack outside `MAP_FONTS` or a bad range. |

- A tile that does not exist answers 204, not 404. MapLibre GL JS and MapLibre Native read 204 as an empty tile (inferred from their source).
- The tile reader keeps the header and the directories of the archive in the isolate. A new R2 `etag` drops them, so an upload of a new archive needs no deploy. A tile read that gets a new `etag` reads the archive again. A miss compares the `etag` of the object with the cached header, so a tile that only the new archive holds is not a miss.
- `tooling/maps/build-places-index.ts` builds `places.json` from the local PMTiles archive (places, named green POIs, and named water points, excluding roads, with a 5 MB guard that falls back to the `places` layer only). The API keeps the parsed index in the isolate and reloads it when the R2 `etag` of `places.json` changes.
- The `etag` of a tile comes from the range read that got its bytes. The `tilesetId` of the manifest is the `etag` of the header that the reader used.
- The tile and glyph answers carry `access-control-allow-origin: *`, so a web app on another origin can use this API as its `MAP_TILES_URL`.
- With `MAP_TILES_URL`, the manifest points the clients at another tile host, and the tile route answers 204. The content security policy of the web lets a page read from an `https` host only.
- The style of the web and the phone comes from one generator, `leveretMapStyle` in `packages/tokens/src/mapStyle.ts`. It has a light and a dark theme. `pnpm tokens:write` writes the two phone files `leveret-map-style-light.json` and `leveret-map-style-dark.json` in `apps/ios/Leveret/Resources/`. The phone loads the file of its colour scheme. The web uses the light theme.
- The direction chevron of the route is an image that each client adds to its map. The pixels come from `packages/tokens/src/mapChevron.ts`. The chevrons need no glyph file, so a map without labels keeps them.
- The web loads MapLibre only on a page with a map, and only when the manifest says `available: true`. The client bundle holds no MapLibre code (`apps/web/test/clientBundle.test.ts`). Without tiles, each map shows its SVG fallback. The route builder shows a grid that takes the same clicks and drags, at the last saved route or run. A failed style, a failed WebGL context, or no tile at all gives the fallback. A tile with status 404 is a failed tile, and a tile with status 204 is an empty part of the map. One failed tile does not give the fallback. A map waits 10 seconds for its tiles. It then shows the tiles that loaded, or the fallback.

Rejected: MapTiler, Stadia and Thunderforest. Their free tiers forbid commercial use or offline download, and their styles are not ours. Rejected: PDOK. It covers the Netherlands only and has no service level.

### Map rendering

| Client | Renderer                                      | Reason                                                    |
| ------ | --------------------------------------------- | --------------------------------------------------------- |
| Web    | MapLibre GL JS (BSD-3-Clause)                 | Reads PMTiles and our style. The old app used it.         |
| Phone  | MapLibre Native for iOS, in a SwiftUI wrapper | The same style file as the web. One look on both clients. |
| Watch  | Our own drawing in SwiftUI `Canvas`           | No map library exists for watchOS that takes our data.    |

The watch map has two steps:

1. First: the route line, the position, the direction and a scale, on a plain ground. The route is a polyline of a few KB (measured: 3 to 16 KB for 21 km).
2. Later: a "route pack" with the paths, water and woods of OpenStreetMap in a band around the route. The backend builds the pack from the same PMTiles data. The size is about 100 KB (guess from an estimate of 210 km of ways).

This is the method of WorkOutDoors, which transfers vector map tiles of an area from the phone to the watch and rotates the map with the runner below the centre (verified, <http://www.workoutdoors.net/Maps.html>, `/UserGuide.html`). WorkOutDoors documents a tile transfer cap because each tile download costs money, and notes that iOS to watchOS file transfer can stall behind another app (verified). Komoot sends a band of 3 km around the route (verified, <https://the5krunner.com/2026/01/26/komoot-apple-watch-app-review/>). Leveret uses one route pack file per route rather than generic MVT tiles on the watch: the watch has no pan, the server drops unused tile layers before transfer, and the pack uses integers and varints only so `LeveretCore` decodes it with Foundation alone.

#### Watch route pack format (`LRP1`) and endpoint

- The pack format is `LRP1`: uncompressed little-endian binary on the 1e-5 degree grid of the watch route polyline, encoded by `packages/models/src/RoutePack.ts`.
- Header (41 bytes): magic `"LRP1"`, `version` (`u8`, 1), `flags` (`u8`, bit 0 set when classes are dropped to fit the byte cap), `bufferM` (`u16`), `originLat` and `originLon` (`i32`), `extentLat` and `extentLon` (`u32`), `routeHash` (8 bytes matching the 16 hex characters of `WatchRoute.hash`), `tilesetHash` (first 8 bytes of SHA-256 of `tilesetId`), and `layerCount` (`u8`).
- Each layer holds `class` (`u8`, 1..7: `waterArea`, `waterLine`, `woods`, `open`, `roadMajor`, `roadMinor`, `path`), `lod` (`u8`, 0 detail or 1 whole-route overview for `waterArea`, `woods`, and `roadMajor`), `geometry` (`u8`, 1 lines or 2 polygons), `byteLength` (`u32`), and varint-encoded features with zigzag delta pairs. A decoder skips unknown `class` or `lod` values by `byteLength` and refuses unknown versions.
- `GET /routes/:routeId/pack` in `RoutesGroup` (behind `SessionAuth`) reads z14 tiles through `TileArchive`, clips features to exact tile bounds (removing tile-buffer copies), filters to the route corridor, simplifies by class and LOD, and steps down the cap ladder (`750, 500, 350, 250 m`, then `roadMinor` trimmed to 150 m, then drop `open`, then drop `woods` with flag bit 0 set) to stay within `393 216` bytes (384 KiB).
- Responses: `200` with `application/vnd.leveret.route-pack`, `etag: "<routeHash>-<tilesetHash>-1"`, and `cache-control: private, max-age=86400`; `304` on matching `if-none-match`; `204` when no archive exists, `MAP_TILES_URL` is set, the route is outside archive bounds, or the pack is empty or exceeds the cap; `404` for a route not owned by the caller.
- No R2 cache exists for route packs in the first slice. The phone caches packs by route hash and tileset, keeping `MapTiles` read-only and avoiding private route shapes in R2.

The first step is in the code. `RouteFollower` in `swift/LeveretCore` finds the place on the line, and `RouteView` in `apps/ios/LeveretWatch` draws it:

- The follower searches 40 segments ahead of the last place first, so the place stays on the right leg of an out-and-back or a crossing. It searches the whole line when the runner leaves the route or takes a shortcut.
- Off the route: more than 30 m from the line for 10 samples in a row. Back on the route: less than 25 m for 3 samples in a row, also before the first place on the route. A fix with an accuracy above 30 m does not count as off the route.
- The follower takes a new place on the line up to 30 m from the runner, the same limit as off the route. So each distance either gives a place or counts as off the route.
- After a pause, the follower searches the whole line, because the runner can continue at another place.
- The finish needs 3 samples with an accuracy of 20 m or better. When 5 such samples show the runner more than 40 m before the finish and in the direction of the route, the route opens again.
- A closed route that the runner starts in the middle gets its start there.
- The frame time and the battery use on a watch are not measured yet (spike 2).

Rejected for the watch: MapKit `Map`. It needs a connection or a cache that the application does not control. Rejected: raster tiles in a band. They need 4 to 17 MB per route (inferred from measured tile counts), and they do not take our style.

### Routing: Valhalla, run by us

- Valhalla has the MIT license, a pedestrian profile with options for tracks and hills, map matching, and elevation per leg (verified, <https://valhalla.github.io/valhalla/api/route/api-reference/>).
- Leveret runs it, so Leveret can store each route. This removes the question of the hosted terms.
- First host: a Cloudflare Container with the graph of the Netherlands in the image. This is the pattern of the scan runner in isagentready. The container stops when no builder session is open.
- A Durable Object keeps the container awake during a builder session, so only the first click waits for a start.
- If the spike fails, the host is one small virtual server (about €8 per month, guess). The API of the backend does not change.

#### Routing in the backend (slice 7)

- The API hides the engine behind `RouteService` (`apps/api/src/routing/`). The contract has `POST /routes/snap`, `POST /routes/elevation` and `GET /routes/router`.
- The API reads `VALHALLA_URL` and `VALHALLA_IMAGE`. When `VALHALLA_URL` is set, the API calls that Valhalla server with a 4 s timeout. When `VALHALLA_URL` is empty and `VALHALLA_IMAGE` is set, the API binds `ValhallaRouter` (`apps/api/src/ValhallaRouter.ts`), a Durable Object backed by a `standard-1` Cloudflare Container (`WEUR`, 5-minute idle timeout, 15 s call budget staying below the 20 s web client limit). Opening the route builder calls `GET /routes/router` (`/status`), which intentionally warms the sleeping container before the runner places waypoints. When both are empty, no container is declared, the direct router draws straight legs with a synthetic elevation profile, and `GET /routes/router` reports `configured: false, state: "unconfigured"`.
- When Valhalla fails on one leg, the API draws that leg straight and marks it as not snapped. The web shows the share of snapped legs.
- Valhalla takes the nearest path when no path is inside the search radius of 25 m. When the routed leg starts or ends more than 50 m from its waypoint, the API draws that leg straight and marks it as not snapped.
- When `/route` or `/height` fails as a service (an answer of 5xx, a timeout, or a transport error), the API answers with direct legs for the whole route, `fallbackReason: "unavailable"`, and a synthetic profile.
- `POST /routes` stores a climb of 0 for a route with a synthetic profile. A synthetic profile is not terrain.
- `VALHALLA_URL` must be an `http:` or `https:` URL. Another value stops the Worker at start.
- `tooling/valhalla/` builds the `linux/amd64` image of the Netherlands with elevation (`--platform=$BUILDPLATFORM` for Stage 1 tile build), tests it with `smoke.sh`, and publishes it to the Cloudflare registry.

Spike 1 local numbers (measured, 2026-12-30, `leveret-valhalla:20261230` on `linux/amd64` under Mac emulation): image 1 633 MiB (< 8 GB), memory 64.4 MiB at rest / 103.2 MiB active, local cold start 1.96 s (1 run; Cloudflare image-pull and scheduling cold start remains to be measured on a deployed stage), warm `/route` 5.6 to 8.3 ms (5 runs, first hit 75.4 ms, < 300 ms), warm `/height` 1.5 to 2.4 ms (5 runs, first hit 46.1 ms). Full record in `tooling/valhalla/README.md`.

Rejected: GraphHopper and Stadia as a service (storage terms). Rejected: OSRM (no elevation, weak for trails). BRouter stays the second choice: it needs little memory (128 MB heap, verified), but it has no map matching.

#### Change a saved route

- The web opens a built route in the builder with its control points and its stored line. It asks the router only after the first change.
- `preference` in the stored route is the path preference of the drawing. A route from before this key opens with the default preference.
- A save sends the whole drawing to `PATCH /routes/:routeId`, and the route keeps its identifier.
- When another client deletes the route during the edit, the builder keeps the drawing. It shows `Deleted elsewhere`, and the runner can save the drawing as a new route.
- An imported route has no control points, so the runner can only rename it.
- [0006](0006-sync-and-offline.md) holds the conflict rules, and the effect on the planned runs and on the watch.

### Elevation

- A built route gets its profile from Valhalla, which reads elevation tiles at graph build.
- An imported GPX file keeps its own elevation values. When it has none, the backend asks Valhalla for the heights of the line.
- A recorded run uses the barometer of the watch, not the terrain model.
- The total climb of a route uses a threshold of 3 m before a climb counts. A terrain model adds false climb on flat ground with dykes and bridges (inferred).

### GPX

- Import reads `trk` and `rte`. Export writes both, because many devices read only `trk` (inferred).
- The backend stores a route as its own document: the points, the distance per point, the height per point, and the control points of the builder. GPX is an import and export format, not the stored format.
- The backend simplifies the line for the watch with Ramer-Douglas-Peucker at 2 to 3 m.

### OpenStreetMap license

Routes of a user stay private to that user, so the share-alike rule does not apply (inferred from the Collective Database Guideline). Leveret does not store OpenStreetMap way identifiers with its own data.

## Cost

|                            | One user                                                     | 2 000 users                                                                           |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Tiles on R2 and the Worker | In the $5 base fee                                           | In the $5 base fee (2.4 million requests, guess of use)                               |
| Valhalla in a container    | A few cents per session (inferred from the container prices) | Depends on open sessions; an always-on `standard-3` is about $52 per month (inferred) |

## Reversal

- Tiles and style: easy. One file and one style.
- Routing engine: easy for new routes, because the backend hides the engine. Old routes keep their stored line.
- Watch drawing: the route line is small. The route pack is a format between backend and watch, so it is hard to change after the watch application ships. Give the pack a version number.

## Spikes

1. Build the Valhalla graph of the Netherlands with elevation. Measure the image size, the memory, the start time of the container and the time of one leg. Pass: the image is below 8 GB, a cold start is below 20 seconds, a warm leg is below 300 ms.
2. Draw one real route of the owner on a watch with `Canvas`, with rotation at one update per second. Measure the frame time and the battery use in one hour.
3. Build one route pack by hand from the PMTiles file. Check the size and whether the heath paths of the owner are in the data.
