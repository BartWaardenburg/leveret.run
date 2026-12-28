import { ROUTE_PACK_TILE_ZOOM } from "@leveret/contract/RoutePack";
import { CreateRouteRequest, RouteResponse } from "@leveret/contract/Routes";
import { encodePolyline, type GeoPoint, offsetPoint } from "@leveret/models/Route";
import {
  decodeRoutePack,
  ROUTE_PACK_FLAG_DROPPED_CLASSES,
  ROUTE_PACK_MAX_FEATURES,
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
import * as Str from "effect/String";
import { sha256HexString } from "../src/auth/crypto.ts";
import { makeApiRoutes } from "../src/http/routes.ts";
import { makeTileBackend, type MapTilesStore } from "../src/maps/backend.ts";
import { buildRoutePack } from "../src/maps/routePack/build.ts";
import { corridorTiles, tileBounds } from "../src/maps/routePack/corridor.ts";
import { makeRoutePackService } from "../src/maps/routePack/service.ts";
import {
  buildPmTilesArchive,
  encodeMvtTile,
  type SyntheticMvtFeature,
} from "./support/mvtFixture.ts";
import { makeSqliteBackend, openMemoryStore } from "./support/userStore.ts";

const EXTENT = 4096;
const ROUTE_HASH = "0123456789abcdef";
const TILESET_HASH = "fedcba9876543210";

const findLayer = (
  layers: ReadonlyArray<RoutePackLayer>,
  kind: RoutePackClass,
  lod: 0 | 1,
): RoutePackLayer | undefined =>
  Option.getOrUndefined(Arr.findFirst(layers, (l) => l.kind === kind && l.lod === lod));

const encodeCreateRouteBody = Schema.encodeEffect(Schema.fromJsonString(CreateRouteRequest));
const decodeRouteResponse = Schema.decodeUnknownEffect(RouteResponse);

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

describe("routePack edge cases", () => {
  const start: GeoPoint = { lat: 52.364, lon: 4.89 };
  const routeLine: ReadonlyArray<GeoPoint> = [
    start,
    offsetPoint(start, 0, 200),
    offsetPoint(start, 0, 400),
  ];
  const [centerTile] = corridorTiles(routeLine, ROUTE_PACK_TILE_ZOOM, 0);

  it("keeps a straight road and a lake edge crossing the corridor when all vertices lie outside the band", () => {
    expect(centerTile).toBeDefined();
    if (centerTile === undefined) return;
    const toPt = (pt: GeoPoint) => geoToTilePoint(centerTile.z, centerTile.x, centerTile.y, pt);
    const box = tileBounds(centerTile.z, centerTile.x, centerTile.y);
    const mid: GeoPoint = { lat: (box.south + box.north) / 2, lon: (box.west + box.east) / 2 };
    const shortRoute: ReadonlyArray<GeoPoint> = [offsetPoint(mid, 0, -50), offsetPoint(mid, 0, 50)];

    // Straight road running east-west through mid with endpoints 900 m away (> 750 m band).
    const crossingRoad: ReadonlyArray<GeoPoint> = [
      offsetPoint(mid, -900, 10),
      offsetPoint(mid, 900, 10),
    ];

    // Large lake whose west edge runs north-south 60 m east of mid, while all 4 corners are > 900 m away.
    const crossingLake: ReadonlyArray<GeoPoint> = [
      offsetPoint(mid, 60, -950),
      offsetPoint(mid, 1200, -950),
      offsetPoint(mid, 1200, 950),
      offsetPoint(mid, 60, 950),
    ];

    const tileBytes = encodeMvtTile([
      {
        name: "roads",
        features: [
          {
            type: "line",
            properties: { kind: "path" },
            geometry: [Arr.map(crossingRoad, toPt)],
          },
        ],
      },
      {
        name: "water",
        features: [
          {
            type: "polygon",
            geometry: [Arr.map(crossingLake, toPt)],
          },
        ],
      },
    ]);

    const packBytes = buildRoutePack({
      line: shortRoute,
      tiles: [{ ...centerTile, bytes: tileBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
    });
    expect(packBytes).not.toBeNull();
    if (packBytes === null) return;
    const decoded = decodeRoutePack(packBytes);
    expect(decoded).not.toBeNull();
    if (decoded === null) return;
    expect(findLayer(decoded.layers, "path", 0)?.features).toHaveLength(1);
    expect(findLayer(decoded.layers, "waterArea", 0)?.features).toHaveLength(1);
  });

  it("enforces the 20 000 feature cap so built packs always decode", () => {
    expect(centerTile).toBeDefined();
    if (centerTile === undefined) return;
    const toPt = (pt: GeoPoint) => geoToTilePoint(centerTile.z, centerTile.x, centerTile.y, pt);
    // 20 500 short parallel paths inside the 100 m band exceed ROUTE_PACK_MAX_FEATURES (20 000).
    const features: Array<SyntheticMvtFeature> = [];
    for (let i = 0; i < 20_500; i += 1) {
      const eastM = -80 + (i % 160);
      const northM = 20 + Math.floor(i / 160) * 2;
      features.push({
        type: "line",
        properties: { kind: "path" },
        geometry: [
          [toPt(offsetPoint(start, eastM, northM)), toPt(offsetPoint(start, eastM, northM + 25))],
        ],
      });
    }
    const tileBytes = encodeMvtTile([{ name: "roads", features }]);
    const packBytes = buildRoutePack({
      line: routeLine,
      tiles: [{ ...centerTile, bytes: tileBytes }],
      routeHash: ROUTE_HASH,
      tilesetHash: TILESET_HASH,
      maxBytes: 2_000_000,
    });
    expect(packBytes).not.toBeNull();
    if (packBytes === null) return;
    const decoded = decodeRoutePack(packBytes);
    expect(decoded).not.toBeNull();
    if (decoded === null) return;
    let totalFeatures = 0;
    for (const layer of decoded.layers) {
      totalFeatures += layer.features.length;
    }
    expect(totalFeatures).toBeLessThanOrEqual(ROUTE_PACK_MAX_FEATURES);
    expect(decoded.flags & ROUTE_PACK_FLAG_DROPPED_CLASSES).toBe(ROUTE_PACK_FLAG_DROPPED_CLASSES);
  });

  it("returns empty cleanly for a 300 km diagonal and a NY-to-NL segment without throwing", () => {
    const diagonal300km: ReadonlyArray<GeoPoint> = [
      { lat: 51.0, lon: 3.5 },
      { lat: 53.0, lon: 6.5 },
    ];
    const nyToNl: ReadonlyArray<GeoPoint> = [
      { lat: 40.7128, lon: -74.006 },
      { lat: 52.3676, lon: 4.9041 },
    ];
    expect(corridorTiles(diagonal300km, ROUTE_PACK_TILE_ZOOM, 750)).toEqual([]);
    expect(corridorTiles(nyToNl, ROUTE_PACK_TILE_ZOOM, 750)).toEqual([]);
    expect(
      buildRoutePack({
        line: diagonal300km,
        tiles: [{ z: 14, x: 8415, y: 5386, bytes: new Uint8Array() }],
        routeHash: ROUTE_HASH,
        tilesetHash: TILESET_HASH,
      }),
    ).toBeNull();
    expect(
      buildRoutePack({
        line: nyToNl,
        tiles: [{ z: 14, x: 8415, y: 5386, bytes: new Uint8Array() }],
        routeHash: ROUTE_HASH,
        tilesetHash: TILESET_HASH,
      }),
    ).toBeNull();
  });

  it.effect(
    "retries cleanly if the archive rotates mid-build instead of tagging mixed tiles",
    () => {
      if (centerTile === undefined) {
        return Effect.void;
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
      const archive = buildPmTilesArchive(
        [{ z: centerTile.z, x: centerTile.x, y: centerTile.y, bytes: mvt }],
        tileBounds(centerTile.z, centerTile.x, centerTile.y),
        ROUTE_PACK_TILE_ZOOM,
      );
      const key = "route-pack-rotation-test.pmtiles";
      const objects = new Map([[key, { bytes: archive, etag: "tileset-v1" }]]);
      let getCalls = 0;
      const rotatingStore: MapTilesStore = {
        head: (k) => {
          const obj = objects.get(k);
          return Effect.succeed(obj === undefined ? null : { etag: obj.etag });
        },
        get: (k, range) => {
          getCalls += 1;
          // Rotate archive on the tile data read (after header/directory reads of v1).
          if (getCalls === 2) {
            objects.set(k, { bytes: archive, etag: "tileset-v2" });
          }
          const obj = objects.get(k);
          if (obj === undefined) {
            return Effect.succeed(null);
          }
          return Effect.succeed(
            range === null
              ? obj
              : {
                  bytes: obj.bytes.slice(range.offset, range.offset + range.length),
                  etag: obj.etag,
                },
          );
        },
      };

      const polyline = encodePolyline(routeLine);
      return Effect.scoped(
        Effect.gen(function* () {
          const store = yield* openMemoryStore;
          const base = makeSqliteBackend(store);
          const config = { archiveKey: key, tilesUrl: null };
          const backend = {
            ...base,
            tiles: makeTileBackend(rotatingStore, config),
            routePack: makeRoutePackService(rotatingStore, config),
          };
          const app = HttpRouter.toWebHandler(
            makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
            { disableLogger: true },
          );
          yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
          const request = (path: string, init?: RequestInit): Effect.Effect<Response> =>
            Effect.promise(() => app.handler(new Request(`http://localhost${path}`, init)));

          const payload = yield* encodeCreateRouteBody({
            name: "Heath loop",
            distanceM: 400,
            shape: "point_to_point",
            polyline,
            watchPolyline: polyline,
          }).pipe(Effect.orDie);
          const createdRes = yield* request("/routes", {
            method: "POST",
            headers: {
              authorization: "Bearer full-token",
              "content-type": "application/json",
            },
            body: payload,
          });
          expect(createdRes.status).toBe(200);
          const created = yield* decodeRouteResponse(
            yield* Effect.promise(() => createdRes.json()),
          ).pipe(Effect.orDie);

          const res = yield* request(`/routes/${created.route.id}/pack`, {
            headers: { authorization: "Bearer full-token" },
          });
          expect(res.status).toBe(200);
          const bytes = new Uint8Array(yield* Effect.promise(() => res.arrayBuffer()));
          const decoded = decodeRoutePack(bytes);
          expect(decoded).not.toBeNull();
          const expectedV2Hash = Str.slice(
            0,
            16,
          )(yield* Effect.orDie(sha256HexString("tileset-v2")));
          expect(decoded?.tilesetHash).toBe(expectedV2Hash);
          expect(res.headers.get("etag")).toBe(`"${decoded?.routeHash}-${expectedV2Hash}-1"`);
        }),
      );
    },
  );
});
