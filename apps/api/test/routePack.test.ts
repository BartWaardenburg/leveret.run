import { ROUTE_PACK_MEDIA_TYPE, ROUTE_PACK_TILE_ZOOM } from "@leveret/contract/RoutePack";
import { CreateRouteRequest, RouteResponse } from "@leveret/contract/Routes";
import { encodePolyline, type GeoPoint, offsetPoint } from "@leveret/models/Route";
import {
  decodeRoutePack,
  ROUTE_PACK_FLAG_DROPPED_CLASSES,
  type RoutePackClass,
  type RoutePackLayer,
} from "@leveret/models/RoutePack";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { makeApiRoutes } from "../src/http/routes.ts";
import { makeTileBackend, type MapTilesStore } from "../src/maps/backend.ts";
import { buildRoutePack } from "../src/maps/routePack/build.ts";
import { corridorTiles, tileBounds } from "../src/maps/routePack/corridor.ts";
import { makeRoutePackService } from "../src/maps/routePack/service.ts";
import { TileArchiveError } from "../src/maps/TileArchive.ts";
import { watchLineHash } from "../src/plan/watchLine.ts";
import {
  buildPmTilesArchive,
  encodeMvtTile,
  type SyntheticMvtFeature,
  type SyntheticMvtLayer,
} from "./support/mvtFixture.ts";
import { makeSqliteBackend, openMemoryStore } from "./support/userStore.ts";

const findLayer = (
  layers: ReadonlyArray<RoutePackLayer>,
  kind: RoutePackClass,
  lod: 0 | 1,
): RoutePackLayer | undefined =>
  Option.getOrUndefined(Arr.findFirst(layers, (l) => l.kind === kind && l.lod === lod));

const encodeCreateRouteBody = Schema.encodeEffect(Schema.fromJsonString(CreateRouteRequest));
const decodeRouteResponse = Schema.decodeUnknownEffect(RouteResponse);

const EXTENT = 4096;
const ROUTE_HASH = "0123456789abcdef";
const TILESET_HASH = "fedcba9876543210";

/** Converts a geographic point into pixel coordinates inside tile `(z, x, y)`. */
const geoToTilePoint = (
  z: number,
  tileX: number,
  tileY: number,
  pt: GeoPoint,
): { readonly x: number; readonly y: number } => {
  const n = 2 ** z;
  const x = (((pt.lon + 180) / 360) * n - tileX) * EXTENT;
  const rad = (pt.lat * Math.PI) / 180;
  const y =
    (((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n - tileY) * EXTENT;
  return { x, y };
};

/** A square polygon around `center` with half-side `halfM` metres. */
const squareAround = (center: GeoPoint, halfM: number): ReadonlyArray<GeoPoint> => [
  offsetPoint(center, -halfM, -halfM),
  offsetPoint(center, halfM, -halfM),
  offsetPoint(center, halfM, halfM),
  offsetPoint(center, -halfM, halfM),
];

const memoryTileStore = (
  objects: ReadonlyMap<string, { readonly bytes: Uint8Array; readonly etag: string }>,
): MapTilesStore => ({
  head: (key) => {
    const obj = objects.get(key);
    return Effect.succeed(obj === undefined ? null : { etag: obj.etag });
  },
  get: (key, range) => {
    const obj = objects.get(key);
    if (obj === undefined) {
      return Effect.succeed(null);
    }
    return Effect.succeed(
      range === null
        ? obj
        : { bytes: obj.bytes.slice(range.offset, range.offset + range.length), etag: obj.etag },
    );
  },
});

let archiveSeq = 0;
const nextArchiveKey = (): string => {
  archiveSeq += 1;
  return `route-pack-test-${archiveSeq}.pmtiles`;
};

describe("buildRoutePack", () => {
  // Base route: 400 m straight north inside one z14 tile in central Amsterdam.
  const start: GeoPoint = { lat: 52.364, lon: 4.89 };
  const routeLine: ReadonlyArray<GeoPoint> = [
    start,
    offsetPoint(start, 0, 200),
    offsetPoint(start, 0, 400),
  ];
  const [centerTile] = corridorTiles(routeLine, ROUTE_PACK_TILE_ZOOM, 0);

  it("maps all 7 Protomaps classes and excludes pier, is_tunnel, and buildings", () => {
    expect(centerTile).toBeDefined();
    if (centerTile === undefined) return;
    const toPt = (pt: GeoPoint) => geoToTilePoint(centerTile.z, centerTile.x, centerTile.y, pt);
    const makeLine = (eastM: number): ReadonlyArray<{ readonly x: number; readonly y: number }> => [
      toPt(offsetPoint(start, eastM, 20)),
      toPt(offsetPoint(start, eastM, 180)),
    ];

    const layers: ReadonlyArray<SyntheticMvtLayer> = [
      {
        name: "water",
        features: [
          {
            type: "polygon",
            geometry: [Arr.map(squareAround(offsetPoint(start, 60, 100), 30), toPt)],
          },
          { type: "line", geometry: [makeLine(40)] },
        ],
      },
      {
        name: "landuse",
        features: [
          {
            type: "polygon",
            properties: { kind: "forest" },
            geometry: [Arr.map(squareAround(offsetPoint(start, -60, 100), 35), toPt)],
          },
          {
            type: "polygon",
            properties: { kind: "park" },
            geometry: [Arr.map(squareAround(offsetPoint(start, -60, 240), 35), toPt)],
          },
          {
            type: "polygon",
            properties: { kind: "industrial" },
            geometry: [Arr.map(squareAround(offsetPoint(start, 80, 240), 35), toPt)],
          },
        ],
      },
      {
        name: "roads",
        features: [
          { type: "line", properties: { kind: "major_road" }, geometry: [makeLine(10)] },
          { type: "line", properties: { kind: "minor_road" }, geometry: [makeLine(20)] },
          { type: "line", properties: { kind: "path" }, geometry: [makeLine(30)] },
          {
            type: "line",
            properties: { kind: "path", kind_detail: "pier" },
            geometry: [makeLine(50)],
          },
          {
            type: "line",
            properties: { kind: "major_road", is_tunnel: true },
            geometry: [makeLine(70)],
          },
          { type: "line", properties: { kind: "rail" }, geometry: [makeLine(90)] },
        ],
      },
      {
        name: "buildings",
        features: [
          {
            type: "polygon",
            geometry: [Arr.map(squareAround(offsetPoint(start, 0, 100), 30), toPt)],
          },
        ],
      },
    ];

    const rawBytes = encodeMvtTile(layers);
    const packBytes = buildRoutePack({
      line: routeLine,
      tiles: [{ z: centerTile.z, x: centerTile.x, y: centerTile.y, bytes: rawBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
    });

    expect(packBytes).not.toBeNull();
    if (packBytes === null) return;
    const decoded = decodeRoutePack(packBytes);
    expect(decoded).not.toBeNull();
    if (decoded === null) return;

    const lod0Kinds = Arr.map(
      Arr.filter(decoded.layers, (layer) => layer.lod === 0),
      (layer) => layer.kind,
    );
    expect(lod0Kinds).toEqual([
      "waterArea",
      "waterLine",
      "woods",
      "open",
      "roadMajor",
      "roadMinor",
      "path",
    ]);

    const lod1Kinds = Arr.map(
      Arr.filter(decoded.layers, (layer) => layer.lod === 1),
      (layer) => layer.kind,
    );
    expect(lod1Kinds).toEqual(["waterArea", "woods", "roadMajor"]);

    // Verify pier, tunnel, rail, and industrial were excluded (1 feature per class).
    for (const layer of decoded.layers) {
      expect(layer.features).toHaveLength(1);
    }
  });

  it("keeps roads inside the band, drops roads outside, and cuts roads crossing the edge", () => {
    expect(centerTile).toBeDefined();
    if (centerTile === undefined) return;
    const toPt = (pt: GeoPoint) => geoToTilePoint(centerTile.z, centerTile.x, centerTile.y, pt);

    const tileBytes = encodeMvtTile([
      {
        name: "roads",
        features: [
          // Inside band (100 m east).
          {
            type: "line",
            properties: { kind: "minor_road" },
            geometry: [[toPt(offsetPoint(start, 100, 50)), toPt(offsetPoint(start, 100, 200))]],
          },
          // Outside band (1200 m east).
          {
            type: "line",
            properties: { kind: "minor_road" },
            geometry: [[toPt(offsetPoint(start, 1200, 50)), toPt(offsetPoint(start, 1200, 200))]],
          },
          // Crosses the 750 m band edge (from 100 m east to 1200 m east in 100 m steps).
          {
            type: "line",
            properties: { kind: "path" },
            geometry: [
              Arr.map([100, 300, 500, 700, 900, 1100, 1300], (eastM) =>
                toPt(offsetPoint(start, eastM, 200)),
              ),
            ],
          },
        ],
      },
    ]);

    const packBytes = buildRoutePack({
      line: routeLine,
      tiles: [{ z: centerTile.z, x: centerTile.x, y: centerTile.y, bytes: tileBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
    });
    expect(packBytes).not.toBeNull();
    if (packBytes === null) return;
    const decoded = decodeRoutePack(packBytes);
    expect(decoded).not.toBeNull();
    if (decoded === null) return;

    const minorLayer = findLayer(decoded.layers, "roadMinor", 0);
    expect(minorLayer?.features).toHaveLength(1);

    const pathLayer = findLayer(decoded.layers, "path", 0);
    expect(pathLayer?.geometry).toBe("line");
    if (pathLayer?.geometry !== "line") return;
    expect(pathLayer.features).toHaveLength(1);
    // The far vertices at 1100 m and 1300 m must be cut off.
    const maxLon = Math.max(...Arr.map(pathLayer.features[0] ?? [], (p) => p.lon));
    expect(maxLon).toBeLessThan(offsetPoint(start, 1050, 200).lon);
  });

  it("clips tile buffer duplicates when a line crosses two adjacent tiles", () => {
    expect(centerTile).toBeDefined();
    if (centerTile === undefined) return;
    const left = centerTile;
    const right = { z: left.z, x: left.x + 1, y: left.y };
    const leftBox = tileBounds(left.z, left.x, left.y);
    const seamLon = leftBox.east;
    const midLat = (leftBox.south + leftBox.north) / 2;

    const crossingRoute: ReadonlyArray<GeoPoint> = [
      { lat: midLat, lon: seamLon - 0.002 },
      { lat: midLat, lon: seamLon + 0.002 },
    ];

    // Both tiles carry the full line extending into the neighbour's buffer (x > 4096 / x < 0).
    const fullLineGeo: ReadonlyArray<GeoPoint> = [
      { lat: midLat, lon: seamLon - 0.002 },
      { lat: midLat, lon: seamLon + 0.002 },
    ];

    const leftTileBytes = encodeMvtTile([
      {
        name: "roads",
        features: [
          {
            type: "line",
            properties: { kind: "path" },
            geometry: [Arr.map(fullLineGeo, (p) => geoToTilePoint(left.z, left.x, left.y, p))],
          },
        ],
      },
    ]);
    const rightTileBytes = encodeMvtTile([
      {
        name: "roads",
        features: [
          {
            type: "line",
            properties: { kind: "path" },
            geometry: [Arr.map(fullLineGeo, (p) => geoToTilePoint(right.z, right.x, right.y, p))],
          },
        ],
      },
    ]);

    const packA = buildRoutePack({
      line: crossingRoute,
      tiles: [
        { ...left, bytes: leftTileBytes },
        { ...right, bytes: rightTileBytes },
      ],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
    });
    // Reversed tile order must produce byte-identical output.
    const packB = buildRoutePack({
      line: crossingRoute,
      tiles: [
        { ...right, bytes: rightTileBytes },
        { ...left, bytes: leftTileBytes },
      ],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
    });

    expect(packA).not.toBeNull();
    expect(packB).not.toBeNull();
    if (packA === null || packB === null) return;
    expect(packA).toEqual(packB);

    const decoded = decodeRoutePack(packA);
    expect(decoded).not.toBeNull();
    if (decoded === null) return;
    const pathLayer = findLayer(decoded.layers, "path", 0);
    expect(pathLayer?.geometry).toBe("line");
    if (pathLayer?.geometry !== "line") return;

    // Exactly two non-overlapping halves meeting at seamLon (no buffer overlap).
    expect(pathLayer.features).toHaveLength(2);
    const [leftPiece, rightPiece] = pathLayer.features;
    expect(leftPiece).toBeDefined();
    expect(rightPiece).toBeDefined();
    if (leftPiece === undefined || rightPiece === undefined) return;
    const leftMaxLon = Math.max(...Arr.map(leftPiece, (p) => p.lon));
    const rightMinLon = Math.min(...Arr.map(rightPiece, (p) => p.lon));
    expect(leftMaxLon).toBeLessThanOrEqual(seamLon + 0.00002);
    expect(rightMinLon).toBeGreaterThanOrEqual(seamLon - 0.00002);
  });

  it("steps down the cap ladder and sets flag bit 0 when dropping classes", () => {
    expect(centerTile).toBeDefined();
    if (centerTile === undefined) return;
    const toPt = (pt: GeoPoint) => geoToTilePoint(centerTile.z, centerTile.x, centerTile.y, pt);

    // Dense fixture: many open parks and woods inside 200 m, plus paths inside 100 m.
    const landuseFeatures: Array<SyntheticMvtFeature> = [];
    for (let i = 0; i < 18; i += 1) {
      const center = offsetPoint(start, -180 + (i % 6) * 60, 40 + Math.floor(i / 6) * 100);
      landuseFeatures.push({
        type: "polygon",
        properties: { kind: i % 2 === 0 ? "park" : "forest" },
        geometry: [Arr.map(squareAround(center, 25), toPt)],
      });
    }
    const roadFeatures: Array<SyntheticMvtFeature> = [
      {
        type: "line",
        properties: { kind: "path" },
        geometry: [[toPt(offsetPoint(start, 10, 20)), toPt(offsetPoint(start, 10, 220))]],
      },
    ];
    // Add minor roads at 600 m (dropped at 500 m buffer) and 200 m (dropped at 150 m tight step).
    for (let i = 0; i < 6; i += 1) {
      roadFeatures.push({
        type: "line",
        properties: { kind: "minor_road" },
        geometry: [
          [toPt(offsetPoint(start, 600, 20 + i * 50)), toPt(offsetPoint(start, 600, 60 + i * 50))],
        ],
      });
    }

    const tileBytes = encodeMvtTile([
      { name: "landuse", features: landuseFeatures },
      { name: "roads", features: roadFeatures },
    ]);

    // Full pack fits comfortably under default 384 KB cap at 750 m buffer.
    const full = buildRoutePack({
      line: routeLine,
      tiles: [{ ...centerTile, bytes: tileBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
    });
    expect(full).not.toBeNull();
    if (full === null) return;
    const decodedFull = decodeRoutePack(full);
    expect(decodedFull?.bufferM).toBe(750);
    expect(decodedFull?.flags).toBe(0);

    // Tight cap forces dropping `open` and `woods`, keeping `path` with flag bit 0 set.
    const tightCap = 90;
    const tight = buildRoutePack({
      line: routeLine,
      tiles: [{ ...centerTile, bytes: tileBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
      maxBytes: tightCap,
    });
    expect(tight).not.toBeNull();
    if (tight === null) return;
    expect(tight.length).toBeLessThanOrEqual(tightCap);
    const decodedTight = decodeRoutePack(tight);
    expect(decodedTight?.bufferM).toBe(250);
    expect((decodedTight?.flags ?? 0) & ROUTE_PACK_FLAG_DROPPED_CLASSES).toBe(
      ROUTE_PACK_FLAG_DROPPED_CLASSES,
    );
    const tightKinds: ReadonlyArray<RoutePackClass> = Arr.map(
      decodedTight?.layers ?? [],
      (l) => l.kind,
    );
    expect(tightKinds).toContain("path");
    expect(tightKinds).not.toContain("open");
    expect(tightKinds).not.toContain("woods");

    // Impossible cap returns null (which the endpoint serves as 204).
    const impossible = buildRoutePack({
      line: routeLine,
      tiles: [{ ...centerTile, bytes: tileBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
      maxBytes: 20,
    });
    expect(impossible).toBeNull();
  });
});

describe("GET /routes/:routeId/pack", () => {
  const start: GeoPoint = { lat: 52.364, lon: 4.89 };
  const routeLine: ReadonlyArray<GeoPoint> = [
    start,
    offsetPoint(start, 0, 200),
    offsetPoint(start, 0, 400),
  ];
  const polyline = encodePolyline(routeLine);
  const [centerTile] = corridorTiles(routeLine, ROUTE_PACK_TILE_ZOOM, 0);

  const makeArchiveWithPath = (): { readonly archive: Uint8Array; readonly key: string } => {
    if (centerTile === undefined) {
      return { archive: new Uint8Array(), key: nextArchiveKey() };
    }
    const toPt = (pt: GeoPoint) => geoToTilePoint(centerTile.z, centerTile.x, centerTile.y, pt);
    const mvt = encodeMvtTile([
      {
        name: "roads",
        features: [
          {
            type: "line",
            properties: { kind: "path" },
            geometry: [[toPt(offsetPoint(start, 20, 20)), toPt(offsetPoint(start, 20, 300))]],
          },
        ],
      },
    ]);
    const bounds = tileBounds(centerTile.z, centerTile.x, centerTile.y);
    const archive = buildPmTilesArchive(
      [{ z: centerTile.z, x: centerTile.x, y: centerTile.y, bytes: mvt }],
      bounds,
      ROUTE_PACK_TILE_ZOOM,
    );
    return { archive, key: nextArchiveKey() };
  };

  const withApp = <A, E>(
    store: MapTilesStore,
    config: { readonly archiveKey: string; readonly tilesUrl: string | null },
    run: (
      request: (path: string, init?: RequestInit) => Effect.Effect<Response>,
    ) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E> =>
    Effect.scoped(
      Effect.gen(function* () {
        const user1Store = yield* openMemoryStore;
        const user2Store = yield* openMemoryStore;
        const base = makeSqliteBackend((userId) => (userId === "user-1" ? user1Store : user2Store));
        const backend = {
          ...base,
          tiles: makeTileBackend(store, config),
          routePack: makeRoutePackService(store, config),
        };
        const app = HttpRouter.toWebHandler(
          makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
        const req = (path: string, init?: RequestInit): Effect.Effect<Response> =>
          Effect.promise(() => app.handler(new Request(`http://localhost${path}`, init)));
        return yield* run(req);
      }),
    );

  const createRoute = (
    request: (path: string, init?: RequestInit) => Effect.Effect<Response>,
    token: string,
    line: string,
  ): Effect.Effect<string> =>
    Effect.gen(function* () {
      const payload = yield* encodeCreateRouteBody({
        name: "Heath loop",
        distanceM: 400,
        shape: "point_to_point",
        polyline: line,
        watchPolyline: line,
      }).pipe(Effect.orDie);
      const res = yield* request("/routes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: payload,
      });
      expect(res.status).toBe(200);
      const raw = yield* Effect.promise(() => res.json());
      const body = yield* decodeRouteResponse(raw).pipe(Effect.orDie);
      return body.route.id;
    });

  it.effect("serves 200 with etag, 304 on matching if-none-match, and 404 for another user", () => {
    const { archive, key } = makeArchiveWithPath();
    const store = memoryTileStore(new Map([[key, { bytes: archive, etag: "tileset-v1" }]]));
    return withApp(store, { archiveKey: key, tilesUrl: null }, (request) =>
      Effect.gen(function* () {
        const routeId = yield* createRoute(request, "full-token", polyline);
        const expectedRouteHash = yield* watchLineHash(polyline);

        // 200 with pack bytes and etag.
        const res = yield* request(`/routes/${routeId}/pack`, {
          headers: { authorization: "Bearer full-token" },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe(ROUTE_PACK_MEDIA_TYPE);
        expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
        const etag = res.headers.get("etag");
        expect(etag).toMatch(new RegExp(`^"${expectedRouteHash}-[0-9a-f]{16}-1"$`, "u"));

        const bytes = new Uint8Array(yield* Effect.promise(() => res.arrayBuffer()));
        const decoded = decodeRoutePack(bytes);
        expect(decoded).not.toBeNull();
        expect(decoded?.routeHash).toBe(expectedRouteHash);
        expect(decoded?.layers).toHaveLength(1);
        expect(decoded?.layers[0]?.kind).toBe("path");

        // 304 on matching if-none-match (exact and weak).
        const notMod = yield* request(`/routes/${routeId}/pack`, {
          headers: {
            authorization: "Bearer full-token",
            "if-none-match": etag ?? "",
          },
        });
        expect(notMod.status).toBe(304);
        expect(notMod.headers.get("etag")).toBe(etag);

        const weakNotMod = yield* request(`/routes/${routeId}/pack`, {
          headers: {
            authorization: "Bearer full-token",
            "if-none-match": `W/${etag ?? ""}`,
          },
        });
        expect(weakNotMod.status).toBe(304);

        // 404 for another user's route.
        const otherUser = yield* request(`/routes/${routeId}/pack`, {
          headers: { authorization: "Bearer other-token" },
        });
        expect(otherUser.status).toBe(404);

        // 403 for watch-scoped session.
        const watchSession = yield* request(`/routes/${routeId}/pack`, {
          headers: { authorization: "Bearer watch-token" },
        });
        expect(watchSession.status).toBe(403);
      }),
    );
  });

  it.effect(
    "returns 204 without an archive, with MAP_TILES_URL, and outside archive bounds",
    () => {
      const { archive, key } = makeArchiveWithPath();
      const emptyStore = memoryTileStore(new Map());
      const fullStore = memoryTileStore(new Map([[key, { bytes: archive, etag: "tileset-v1" }]]));

      return Effect.gen(function* () {
        // No archive in bucket -> 204.
        yield* withApp(emptyStore, { archiveKey: key, tilesUrl: null }, (request) =>
          Effect.gen(function* () {
            const routeId = yield* createRoute(request, "full-token", polyline);
            const res = yield* request(`/routes/${routeId}/pack`, {
              headers: { authorization: "Bearer full-token" },
            });
            expect(res.status).toBe(204);
          }),
        );

        // MAP_TILES_URL set -> 204.
        yield* withApp(
          fullStore,
          { archiveKey: key, tilesUrl: "https://tiles.example/{z}/{x}/{y}.mvt" },
          (request) =>
            Effect.gen(function* () {
              const routeId = yield* createRoute(request, "full-token", polyline);
              const res = yield* request(`/routes/${routeId}/pack`, {
                headers: { authorization: "Bearer full-token" },
              });
              expect(res.status).toBe(204);
            }),
        );

        // Route outside archive bounds -> 204.
        const outsideLine = encodePolyline([
          { lat: 40.7128, lon: -74.006 },
          { lat: 40.715, lon: -74.006 },
        ]);
        yield* withApp(fullStore, { archiveKey: key, tilesUrl: null }, (request) =>
          Effect.gen(function* () {
            const routeId = yield* createRoute(request, "full-token", outsideLine);
            const res = yield* request(`/routes/${routeId}/pack`, {
              headers: { authorization: "Bearer full-token" },
            });
            expect(res.status).toBe(204);
          }),
        );

        // Failing R2 store maps TileArchiveError -> 500 InternalError without leaking cause.
        const brokenStore: MapTilesStore = {
          head: () => Effect.fail(new TileArchiveError({ message: "R2 secret failure" })),
          get: () => Effect.fail(new TileArchiveError({ message: "R2 secret failure" })),
        };
        yield* withApp(brokenStore, { archiveKey: key, tilesUrl: null }, (request) =>
          Effect.gen(function* () {
            const routeId = yield* createRoute(request, "full-token", polyline);
            const res = yield* request(`/routes/${routeId}/pack`, {
              headers: { authorization: "Bearer full-token" },
            });
            expect(res.status).toBe(500);
            const text = yield* Effect.promise(() => res.text());
            expect(text).not.toContain("R2 secret failure");
          }),
        );
      });
    },
  );
});
